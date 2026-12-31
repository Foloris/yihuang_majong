#!/usr/bin/env python3
"""宜黄麻将正式 V3 ONNX FP32 推理 sidecar 服务（仅监听 127.0.0.1）。

特点：
- 零额外 Web 框架依赖（仅 Python 标准库 + numpy + onnxruntime）。
- 启动时加载 v3_full_fp32.onnx，严格单进程串行锁推理，防止 2C2G 内存尖峰。
- 仅绑定 127.0.0.1，绝不直接暴露公网。
- 提供 /health、/infer（单步）、/infer_batch（整场/整局复盘批量推理）。
"""
import argparse
import base64
import ctypes
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
import onnxruntime as ort

CHANNELS = 257
WIDTH = 34
ACT_DIM = 38
MODEL_VERSION = "v3-onnx-fp32"
MAX_BATCH = 256
MAX_BODY_BYTES = 8 * 1024 * 1024


def rss_mb():
    if os.name == "nt":
        from ctypes import wintypes

        class PMC(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        pmc = PMC()
        pmc.cb = ctypes.sizeof(pmc)
        k32 = ctypes.windll.kernel32
        k32.GetCurrentProcess.restype = wintypes.HANDLE
        h = k32.GetCurrentProcess()
        ps = ctypes.windll.psapi
        ps.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD]
        ps.GetProcessMemoryInfo.restype = wintypes.BOOL
        if ps.GetProcessMemoryInfo(h, ctypes.byref(pmc), pmc.cb):
            return round(pmc.WorkingSetSize / 1048576.0, 1)
        return None
    try:
        with open("/proc/self/statm", "r", encoding="ascii") as f:
            rss_pages = int(f.read().split()[1])
        return round(rss_pages * os.sysconf("SC_PAGE_SIZE") / 1048576.0, 1)
    except Exception:
        return None


def sigmoid(x):
    x = np.clip(x, -40.0, 40.0)
    return 1.0 / (1.0 + np.exp(-x))


def masked_softmax(logits, masks):
    # logits: (N, 38) float32, masks: (N, 38) uint8
    valid = masks > 0
    neg_inf = np.float32(-1e9)
    masked = np.where(valid, logits, neg_inf)
    row_max = np.max(masked, axis=1, keepdims=True)
    exp = np.where(valid, np.exp(np.clip(masked - row_max, -60.0, 0.0)), 0.0)
    denom = np.sum(exp, axis=1, keepdims=True)
    probs = np.where(denom > 0, exp / np.maximum(denom, 1e-12), 0.0)
    return probs.astype(np.float32)


class OnnxEngine:
    def __init__(self, model_path, threads=2, model_version=MODEL_VERSION):
        self.model_path = str(Path(model_path).resolve())
        self.model_version = model_version
        so = ort.SessionOptions()
        so.intra_op_num_threads = max(1, int(threads))
        so.inter_op_num_threads = 1
        so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        self.sess = ort.InferenceSession(
            self.model_path, sess_options=so, providers=["CPUExecutionProvider"]
        )
        self.input_name = self.sess.get_inputs()[0].name
        self.output_names = [o.name for o in self.sess.get_outputs()]
        self.lock = threading.Lock()
        self.started_at = int(time.time() * 1000)
        self.requests = 0
        self.total_states = 0

        # 启动预热，消除首次请求冷启动抖动
        dummy = np.zeros((1, CHANNELS, WIDTH), dtype=np.uint8)
        self.sess.run(None, {self.input_name: dummy})

    def infer_batch(self, feats, masks, include_danger=False):
        n = int(feats.shape[0])
        if n == 0:
            return {
                "ok": True,
                "modelVersion": self.model_version,
                "elapsedMs": 0.0,
                "probs": [],
                "values": [],
                "oppTenpai": [],
            }
        t0 = time.perf_counter()
        probs_all = []
        values_all = []
        tenpai_all = []
        danger_all = [] if include_danger else None

        with self.lock:
            for start in range(0, n, 64):
                end = min(n, start + 64)
                chunk_f = np.ascontiguousarray(feats[start:end], dtype=np.uint8)
                chunk_m = np.ascontiguousarray(masks[start:end], dtype=np.uint8)
                outs = self.sess.run(None, {self.input_name: chunk_f})
                logits = outs[0].astype(np.float32)
                probs = masked_softmax(logits, chunk_m)
                probs_all.append(probs)

                if len(outs) > 1:
                    values_all.append(outs[1].astype(np.float32).reshape(-1))
                else:
                    values_all.append(np.zeros((end - start,), dtype=np.float32))

                if len(outs) > 2:
                    tenpai_all.append(sigmoid(outs[2].astype(np.float32)))
                else:
                    tenpai_all.append(np.zeros((end - start, 3), dtype=np.float32))

                if include_danger and len(outs) > 3:
                    # 取三家对手对该牌最高荣和危险度 max over 3 opponents -> (chunk, 34)
                    d_sig = sigmoid(outs[3].astype(np.float32))
                    d_max = np.max(d_sig, axis=1)
                    danger_all.append(d_max)

            self.requests += 1
            self.total_states += n

        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        probs_np = np.concatenate(probs_all, axis=0)
        vals_np = np.concatenate(values_all, axis=0)
        tenpai_np = np.concatenate(tenpai_all, axis=0)

        res = {
            "ok": True,
            "modelVersion": self.model_version,
            "elapsedMs": elapsed_ms,
            "probs": np.round(probs_np, 5).tolist(),
            "values": np.round(vals_np, 4).tolist(),
            "oppTenpai": np.round(tenpai_np, 4).tolist(),
        }
        if include_danger and danger_all:
            d_np = np.concatenate(danger_all, axis=0)
            res["danger"] = np.round(d_np, 4).tolist()
        return res

    def health(self):
        return {
            "ok": True,
            "modelVersion": self.model_version,
            "modelPath": self.model_path,
            "outputs": self.output_names,
            "requests": self.requests,
            "totalStates": self.total_states,
            "startedAt": self.started_at,
            "rssMb": rss_mb(),
        }


def make_handler(engine):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            # 保持日志简洁，仅打印启动与异常
            return

        def _send_json(self, code, obj):
            body = json.dumps(obj, separators=(",", ":")).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self):
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length < 0 or length > MAX_BODY_BYTES:
                raise ValueError("body too large")
            raw = self.rfile.read(length) if length > 0 else b"{}"
            return json.loads(raw.decode("utf-8"))

        def do_GET(self):
            if self.path == "/health":
                return self._send_json(200, engine.health())
            return self._send_json(404, {"ok": False, "error": "not found"})

        def do_POST(self):
            if self.path not in ("/infer", "/infer_batch"):
                return self._send_json(404, {"ok": False, "error": "not found"})
            try:
                body = self._read_json()
                feats_b64 = body.get("featsB64") or body.get("featB64")
                masks_b64 = body.get("masksB64") or body.get("maskB64")
                if not isinstance(feats_b64, str) or not isinstance(masks_b64, str):
                    return self._send_json(400, {"ok": False, "error": "missing featsB64/masksB64"})

                f_bytes = base64.b64decode(feats_b64)
                m_bytes = base64.b64decode(masks_b64)
                state_bytes = CHANNELS * WIDTH
                if len(f_bytes) % state_bytes != 0:
                    return self._send_json(400, {"ok": False, "error": "invalid feat byte length"})
                n = len(f_bytes) // state_bytes
                if n > MAX_BATCH:
                    return self._send_json(400, {"ok": False, "error": f"batch too large (max {MAX_BATCH})"})
                if len(m_bytes) != n * ACT_DIM:
                    return self._send_json(400, {"ok": False, "error": "invalid mask byte length"})

                feats = np.frombuffer(f_bytes, dtype=np.uint8).reshape(n, CHANNELS, WIDTH)
                masks = np.frombuffer(m_bytes, dtype=np.uint8).reshape(n, ACT_DIM)
                include_danger = bool(body.get("includeDanger", False))
                out = engine.infer_batch(feats, masks, include_danger=include_danger)
                return self._send_json(200, out)
            except ValueError as e:
                return self._send_json(400, {"ok": False, "error": str(e)})
            except Exception as e:
                return self._send_json(500, {"ok": False, "error": str(e)})

    return Handler


def main():
    parser = argparse.ArgumentParser(description="Yihuang Mahjong V3 ONNX FP32 sidecar server")
    parser.add_argument(
        "--model",
        default=os.environ.get("AI_V3_MODEL", "training/.runs/p6-deploy/task2a/onnx/v3_full_fp32.onnx"),
    )
    parser.add_argument("--host", default=os.environ.get("AI_V3_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("AI_V3_PORT", "3001")))
    parser.add_argument("--threads", type=int, default=int(os.environ.get("AI_V3_THREADS", "2")))
    parser.add_argument("--version", default=os.environ.get("AI_V3_VERSION", MODEL_VERSION))
    args = parser.parse_args()

    # 强制禁止绑定公网地址，除非显式传环境变量允许（默认只允许 loopback）
    if args.host not in ("127.0.0.1", "localhost", "::1") and os.environ.get("AI_V3_ALLOW_REMOTE") != "1":
        raise SystemExit(f"Refusing to bind non-loopback host: {args.host}")

    engine = OnnxEngine(args.model, threads=args.threads, model_version=args.version)
    srv = ThreadingHTTPServer((args.host, args.port), make_handler(engine))
    print(
        f"[yihuang-ai-v3] listening on http://{args.host}:{args.port} "
        f"model={engine.model_version} path={engine.model_path} rss={rss_mb()}MB",
        flush=True,
    )
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
