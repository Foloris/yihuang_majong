#!/usr/bin/env python3
"""P2 数据打包：JSONL.gz -> 紧凑二进制 memmap (.npy, uint8/float16)。

用法：
  python training/v3/pack.py <runNameOrDir> [--out=DIR] [--workers=N] [--bench]
  python training/v3/pack.py --bench-dir=DIR [--split=train] [--batch-size=256]

输出（默认 <runDir>/packed）：
  arrays/<field>.npy     每个字段一个 memmap 文件，可直接 np.load(mmap_mode='r')
  index/{train,val,test}_idx.npy  split 样本下标（int32，升序）
  manifest.json          源 manifest 哈希、字段 dtype/shape/sha256、split 统计等

字段与采集 schema p2-v1 一一对应；tokens:
  obs_hand            (N,34) uint8   自己手牌计数
  obs_unseen          (N,34) uint8   obs.unseen
  obs_discards        (N,4,34) uint8 仅由公开事件前缀统计的舍牌次数
  obs_scores          (N,4) float16  当前公开分数
  obs_scalars         (N,8) uint8    seat,style_id,dealer,wall,turn,totalDiscards,afterPon,furiten
  obs_drawn_rinshan   (N,2) uint8    drawnTile+1（0=null）, rinshan
  obs_call            (N,3) uint8    kindId(0 none,1 discard,2 chankan), from, tile
  obs_moves_len       (N,) uint8
  action_target       (N,) uint8
  action_type         (N,) uint8     0 discard,1 ankan,2 kakan,3 tsumo,4 ron,5 pon,6 kan,7 skip
  action_tile         (N,) uint8     255=none
  final_return        (N,) float16
  opp_tenpai          (N,3) uint8
  opp_route           (N,3,5) uint8
  danger_ron          (N,3,34) uint8
  danger_pts          (N,3,34) float16
  belief_counts       (N,4,34) uint8
  style_id,seat,rotation,split (N,) uint8
  decision_idx        (N,) uint16
  game_id,wall_id     (N,) uint32
"""

import argparse
import gc
import gzip
import hashlib
import json
import multiprocessing as mp
import os
import sys
import time
from pathlib import Path

import numpy as np

PACK_VERSION = "p3-pack-v3"
SCHEMA_VERSION = "p2-v1"
ACTION_TYPE_IDS = {
    "discard": 0, "ankan": 1, "kakan": 2, "tsumo": 3,
    "ron": 4, "pon": 5, "kan": 6, "skip": 7,
}
# P3 策略动作空间 38 维：0..33 打牌牌种，34 碰，35 杠（暗/明/加），36 自摸/胡，37 过。
ACTION_DIM = 38


def canonical_action_id(move: str) -> int:
    if move.startswith("discard:"):
        return int(move.split(":", 1)[1])
    if move == "pon":
        return 34
    if move == "kan" or move.startswith("ankan:") or move.startswith("kakan:"):
        return 35
    if move == "tsumo" or move == "ron":
        return 36
    if move == "skip":
        return 37
    raise ValueError(f"unknown move string: {move}")
SPLIT_IDS = {"train": 0, "val": 1, "test": 2}
SPLIT_NAMES = {0: "train", 1: "val", 2: "test"}

# name, dtype, trailing shape (without N)
FIELDS_SPEC = [
    ("obs_hand", "uint8", (34,)),
    ("obs_unseen", "uint8", (34,)),
    ("obs_discards", "uint8", (4, 34)),
    ("obs_scores", "float16", (4,)),
    ("obs_scalars", "uint8", (8,)),
    ("obs_drawn_rinshan", "uint8", (2,)),
    ("obs_call", "uint8", (3,)),
    # P3 非路线通道构建所需（与 encode.js 257 通道严格一致）：
    # obs_rel_melds[r][m][0..3]：kindCode(0/1 pon/2 kan), kanCode(0/1 daiminkan/2 kakan/3 ankan),
    #                              tilePlus1(0=隐藏), openFlag；r=0..3 相对座位（下/对/上/自己）
    ("obs_rel_melds", "uint8", (4, 4, 4)),
    # obs_recent_discards[r][d][0..2]：tilePlus1(0=空), mode(1手切/2摸切), prior(0..255)；d=0 最近
    ("obs_recent_discards", "uint8", (4, 20, 3)),
    # obs_tsumo_streak[r]：该相对座位当前连续摸切长度
    ("obs_tsumo_streak", "uint8", (4,)),
    ("obs_moves_len", "uint8", ()),
    ("action_target", "uint8", ()),
    ("action_id", "uint8", ()),
    ("action_mask", "uint8", (ACTION_DIM,)),
    ("action_type", "uint8", ()),
    ("action_tile", "uint8", ()),
    ("final_return", "float16", ()),
    ("opp_tenpai", "uint8", (3,)),
    ("opp_route", "uint8", (3, 5)),
    ("danger_ron", "uint8", (3, 34)),
    ("danger_pts", "float16", (3, 34)),
    ("belief_counts", "uint8", (4, 34)),
    ("style_id", "uint8", ()),
    ("seat", "uint8", ()),
    ("decision_idx", "uint16", ()),
    ("game_id", "uint32", ()),
    ("wall_id", "uint32", ()),
    ("rotation", "uint8", ()),
    ("split", "uint8", ()),
]
FIELD_NAMES = [f[0] for f in FIELDS_SPEC]
FIELD_HEADER_DTYPES = {name: np.dtype(dtype) for name, dtype, _ in FIELDS_SPEC}


def resolve_run_dir(arg: str) -> Path:
    p = Path(arg)
    if p.is_dir():
        return p.resolve()
    base = Path(__file__).resolve().parent.parent / ".runs" / arg
    if base.is_dir():
        return base.resolve()
    raise FileNotFoundError(f"run dir not found: {arg}")


def _full_shape(n: int, shape):
    return (n,) + tuple(shape) if shape else (n,)


def _file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(4 * 1024 * 1024)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


_WORKER = {}


def _init_worker(out_arrays: str, spec):
    arrays = {}
    for name, dtype, shape in spec:
        arrays[name] = np.load(Path(out_arrays) / f"{name}.npy", mmap_mode="r+")
    _WORKER["arrays"] = arrays


def _counts34(ids):
    c = [0] * 34
    for x in ids:
        c[int(x)] += 1
    return c


def _pack_shard(task):
    run_dir_s, shard, offset = task
    root = Path(run_dir_s)
    arrays = _WORKER["arrays"]
    file = root / shard["file"]
    gz = file.read_bytes()
    sha = hashlib.sha256(gz).hexdigest()
    if shard.get("sha256") and sha != shard["sha256"]:
        raise ValueError(f"source shard sha mismatch {shard['file']}")
    lines = gzip.decompress(gz).decode("utf-8").splitlines()
    if len(lines) != shard["games"]:
        raise ValueError(f"shard {shard['file']} lines {len(lines)} != games {shard['games']}")

    meta = _WORKER.get("meta")
    styles = meta["styles"]
    style_ids = {s: i for i, s in enumerate(styles)}

    buf = {name: [] for name in FIELD_NAMES}
    # 逐局解析，事件前缀在局内递增；逐字段批量写入 memmap 减少系统调用。
    sample_count = 0
    for li, line in enumerate(lines):
        row = json.loads(line)
        events = row["events"]
        disc = np.zeros((4, 34), dtype=np.uint8)
        seen = [0] * 34
        recent = [[] for _ in range(4)]  # 每家最近最多 20 次舍牌 (tile, mode, prior)，时序
        streak = [0, 0, 0, 0]
        ev_pos = 0
        for di, d in enumerate(row["decisions"]):
            obs = d["obs"]
            lab = d["labels"]
            seat = int(obs["seat"])
            style_id = style_ids[obs["style"]]
            hc = _counts34(obs["hand"])
            unseen = [ord(ch) - 48 for ch in obs["unseen"]]
            if len(unseen) != 34:
                raise ValueError(f"bad unseen game {row['game']} dec {di}")
            until = int(obs["until"])
            while ev_pos < until:
                e = events[ev_pos]
                kind = e[0]
                if kind == "discard":
                    s = int(e[1])
                    tile = int(e[2])
                    flag = e[3]
                    tsumogiri = 1 if (flag is True or flag == 1 or flag == "1") else 0
                    if 0 <= tile < 34:
                        prior = seen[tile]
                        seen[tile] = min(255, seen[tile] + 1)
                        lst = recent[s]
                        lst.append((tile, 2 if tsumogiri else 1, prior))
                        if len(lst) > 20:
                            lst.pop(0)
                        streak[s] = min(255, streak[s] + 1) if tsumogiri else 0
                        disc[s, tile] = min(255, int(disc[s, tile]) + 1)
                elif kind == "pon":
                    tile = e[2]
                    if tile is not None and 0 <= int(tile) < 34:
                        t = int(tile)
                        # 碰亮出 2 张（被碰舍牌此前已由 discard 事件计入）
                        seen[t] = min(255, seen[t] + 2)
                elif kind == "kan":
                    tile = e[2]
                    kt = e[3]
                    if tile is not None and 0 <= int(tile) < 34:
                        t = int(tile)
                        if kt == "kakan":
                            seen[t] = min(255, seen[t] + 1)
                        elif kt == "ankan":
                            pass  # 暗杠不公开牌种
                        else:
                            seen[t] = min(255, seen[t] + 3)  # 直杠亮出 3 张
                ev_pos += 1

            # 相对座位 r=0..3：下家/对家/上家/自己
            rel_seats = [(seat + 1) % 4, (seat + 2) % 4, (seat + 3) % 4, seat]
            rec_rel = np.zeros((4, 20, 3), dtype=np.uint8)
            streak_rel = np.zeros((4,), dtype=np.uint8)
            for r, abss in enumerate(rel_seats):
                lst = recent[abss]
                ln = len(lst)
                for dd in range(ln):
                    tile, mode, prior = lst[ln - 1 - dd]
                    rec_rel[r, dd, 0] = tile + 1
                    rec_rel[r, dd, 1] = mode
                    rec_rel[r, dd, 2] = prior
                streak_rel[r] = streak[abss]

            rel_melds = np.zeros((4, 4, 4), dtype=np.uint8)
            pub = obs.get("publicMelds") or [[], [], [], []]
            own_melds = obs.get("melds") or []
            for r, abss in enumerate(rel_seats):
                if r == 3:
                    # 自己的副露（含暗杠真实牌种）
                    for mi, m in enumerate(own_melds[:4]):
                        kind_s, tile_id, _tiles_len, open_flag, kan_t, _from = m
                        kind_code = 1 if kind_s == "pon" else (2 if kind_s == "kan" else 0)
                        kan_code = 1 if kan_t == "daiminkan" else (
                            2 if kan_t == "kakan" else (3 if kan_t == "ankan" else 0))
                        tile_p1 = int(tile_id) + 1 if tile_id is not None else 0
                        rel_melds[r, mi] = [kind_code, kan_code, tile_p1, 1 if open_flag else 0]
                else:
                    for mi, m in enumerate((pub[abss] or [])[:4]):
                        kind_s, tile_id, _tiles_len, kan_t, _from = m
                        kind_code = 1 if kind_s == "pon" else (2 if kind_s == "kan" else 0)
                        kan_code = 1 if kan_t == "daiminkan" else (
                            2 if kan_t == "kakan" else (3 if kan_t == "ankan" else 0))
                        if tile_id is None:
                            # 对手暗杠（或非公开副露）：牌种隐藏
                            tile_p1 = 0
                            open_flag = 0
                        else:
                            tile_p1 = int(tile_id) + 1
                            open_flag = 1
                        rel_melds[r, mi] = [kind_code, kan_code, tile_p1, open_flag]
            call = obs["call"]
            if call is None:
                call_vec = [0, 255, 255]
            else:
                call_vec = [1 if call[0] == "discard" else 2, int(call[1]), int(call[2])]
            scores = [float(x) for x in obs["scores"]]
            if any(not np.isfinite(x) or abs(x) > 60000 for x in scores):
                raise ValueError(f"score out of float16 range game {row['game']}")
            fr = float(lab["final_return"])
            if not np.isfinite(fr) or abs(fr) > 60000:
                raise ValueError(f"final_return out of float16 range game {row['game']}")
            target = int(lab["action_target"])
            moves = obs["moves"]
            if not (0 <= target < len(moves)):
                raise ValueError(f"bad action_target game {row['game']} dec {di}")
            move_target = moves[target]
            mask = np.zeros(ACTION_DIM, dtype=np.uint8)
            for mv in moves:
                mask[canonical_action_id(mv)] = 1
            aid = canonical_action_id(move_target)
            if mask[aid] != 1:
                raise ValueError(f"action_id not in mask game {row['game']} dec {di}")
            if ":" in move_target:
                atype_s, atile_s = move_target.split(":", 1)
                atile = int(atile_s)
            else:
                atype_s, atile = move_target, 255
            atype = ACTION_TYPE_IDS[atype_s]
            drawn = obs["drawnTile"]
            buf["obs_hand"].append(hc)
            buf["obs_unseen"].append(unseen)
            buf["obs_discards"].append(disc.copy().reshape(-1))
            buf["obs_scores"].append(scores)
            buf["obs_scalars"].append([
                seat, style_id, int(obs["dealer"]), int(obs["wall"]), int(obs["turn"]),
                int(obs["totalDiscards"]), 1 if obs["afterPon"] else 0, 1 if obs["furiten"] else 0
            ])
            buf["obs_drawn_rinshan"].append([0 if drawn is None else int(drawn) + 1, 1 if obs["rinshan"] else 0])
            buf["obs_call"].append(call_vec)
            buf["obs_rel_melds"].append(rel_melds.copy())
            buf["obs_recent_discards"].append(rec_rel.copy())
            buf["obs_tsumo_streak"].append(streak_rel.copy())
            buf["obs_moves_len"].append(len(moves))
            buf["action_target"].append(target)
            buf["action_id"].append(aid)
            buf["action_mask"].append(mask.copy())
            buf["action_type"].append(atype)
            buf["action_tile"].append(atile)
            buf["final_return"].append(fr)
            buf["opp_tenpai"].append([int(x) for x in lab["opp_tenpai"]])
            buf["opp_route"].append([[int(x) for x in r] for r in lab["opp_route"]])
            buf["danger_ron"].append([[int(x) for x in r] for r in lab["danger_ron"]])
            buf["danger_pts"].append([[float(x) for x in r] for r in lab["danger_pts"]])
            buf["belief_counts"].append([[int(x) for x in r] for r in lab["belief_counts"]])
            buf["style_id"].append(style_id)
            buf["seat"].append(seat)
            buf["decision_idx"].append(int(obs["idx"]))
            buf["game_id"].append(int(row["game"]))
            buf["wall_id"].append(int(row["wall"]))
            buf["rotation"].append(int(row["rotation"]))
            buf["split"].append(SPLIT_IDS[row["split"]])
            sample_count += 1

    if sample_count != shard["samples"]:
        raise ValueError(f"shard {shard['file']} samples {sample_count} != meta {shard['samples']}")
    end = offset + sample_count
    for name, dtype, shape in FIELDS_SPEC:
        arr = arrays[name]
        full_shape = _full_shape(sample_count, shape)
        data = np.asarray(buf[name], dtype=dtype).reshape(full_shape)
        arr[offset:end] = data
        arr.flush()
    return shard["start"], sample_count


def pack_run(run_dir: Path, out_dir: Path, workers: int = 8, verify_source_sha: bool = True):
    t0 = time.time()
    manifest_path = run_dir / "manifest.json"
    manifest_raw = manifest_path.read_bytes()
    manifest = json.loads(manifest_raw.decode("utf-8"))
    if manifest.get("schema_version") != SCHEMA_VERSION:
        raise ValueError(f"schema_version mismatch: {manifest.get('schema_version')}")
    n_samples = int(manifest["samples"])
    styles = manifest["styles"]
    shards = sorted(manifest["shards"], key=lambda s: int(s["start"]))
    if not shards:
        raise ValueError("no shards in manifest")
    total = 0
    tasks = []
    for sh in shards:
        if verify_source_sha and not sh.get("sha256"):
            raise ValueError(f"missing source sha256 {sh.get('file')}")
        tasks.append((str(run_dir), sh, total))
        total += int(sh["samples"])
    if total != n_samples:
        raise ValueError(f"manifest samples {n_samples} != sum shard samples {total}")

    out_dir.mkdir(parents=True, exist_ok=True)
    out_arrays = out_dir / "arrays"
    out_index = out_dir / "index"
    out_arrays.mkdir(parents=True, exist_ok=True)
    out_index.mkdir(parents=True, exist_ok=True)

    # 预分配带 .npy 头的 memmap 文件，worker 在互不重叠的样本区间直接写盘。
    for name, dtype, shape in FIELDS_SPEC:
        path = out_arrays / f"{name}.npy"
        arr = np.lib.format.open_memmap(path, mode="w+", dtype=np.dtype(dtype), shape=_full_shape(n_samples, shape))
        del arr
    gc.collect()

    done = 0
    workers = max(1, min(int(workers), len(tasks)))
    if workers == 1:
        _init_worker(str(out_arrays), FIELDS_SPEC)
        _WORKER["meta"] = {"styles": styles}
        results = [_pack_shard(t) for t in tasks]
    else:
        with mp.Pool(processes=workers, initializer=_init_pool_worker,
                     initargs=(str(out_arrays), FIELDS_SPEC, {"styles": styles})) as pool:
            results = []
            for res in pool.imap_unordered(_pack_shard, tasks, chunksize=1):
                results.append(res)
                done += res[1]
                if len(results) % 100 == 0:
                    print(f"packed shards {len(results)}/{len(tasks)} samples={done}", flush=True)
    packed_samples = sum(r[1] for r in results)
    if packed_samples != n_samples or len(results) != len(tasks):
        raise ValueError(f"pack incomplete {packed_samples}/{n_samples} shards {len(results)}/{len(tasks)}")
    gc.collect()

    # split 索引
    split_arr = np.load(out_arrays / "split.npy", mmap_mode="r")
    split_stats = {}
    for code, sp in SPLIT_NAMES.items():
        idx = np.nonzero(split_arr == code)[0].astype(np.int32)
        idx_path = out_index / f"{sp}_idx.npy"
        np.save(idx_path, idx)
        split_stats[sp] = {
            "samples": int(idx.size),
            "games": int(manifest.get("split", {}).get(sp, {}).get("games", 0)),
            "index_file": f"index/{sp}_idx.npy",
        }
    del split_arr

    fields_meta = []
    for name, dtype, shape in FIELDS_SPEC:
        path = out_arrays / f"{name}.npy"
        fields_meta.append({
            "name": name,
            "file": f"arrays/{name}.npy",
            "dtype": str(np.dtype(dtype)),
            "shape": list(_full_shape(n_samples, shape)),
            "sha256": _file_sha256(path),
        })
    pack_manifest = {
        "pack_version": PACK_VERSION,
        "schema_version": SCHEMA_VERSION,
        "source_manifest_sha256": hashlib.sha256(manifest_raw).hexdigest(),
        "source": {
            "games": int(manifest["n"]),
            "samples": n_samples,
            "seed": manifest.get("seed"),
            "shards": len(shards),
            "split": manifest.get("split"),
        },
        "style_names": styles,
        "action_type_ids": ACTION_TYPE_IDS,
        "split_ids": SPLIT_IDS,
        "splits": split_stats,
        "fields": fields_meta,
    }
    # 计算 arrays 总字节数（按文件实测）
    total_bytes = sum((out_arrays / f"{name}.npy").stat().st_size for name in FIELD_NAMES)
    pack_manifest["bytes"] = total_bytes
    (out_dir / "manifest.json").write_text(json.dumps(pack_manifest, ensure_ascii=False, indent=2))
    print(f"pack done: {packed_samples} samples, {total_bytes / 1e6:.1f} MB, {time.time() - t0:.1f}s -> {out_dir}", flush=True)
    return pack_manifest


def _init_pool_worker(out_arrays, spec, meta):
    _init_worker(out_arrays, spec)
    _WORKER["meta"] = meta


# ---------------------------------------------------------------- DataLoader
class PackedDataset:
    """PyTorch map-style dataset，基于 .npy memmap 零 JSONL 解析。"""

    def __init__(self, packed_dir, split="train"):
        packed_dir = Path(packed_dir)
        self.dir = packed_dir.resolve()
        m = json.loads((self.dir / "manifest.json").read_text())
        self.manifest = m
        if split not in m["splits"]:
            raise KeyError(split)
        self.split = split
        idx = np.load(self.dir / m["splits"][split]["index_file"], mmap_mode="r")
        self.indices = np.asarray(idx, dtype=np.int64)
        self.fields = [f["name"] for f in m["fields"]]
        self.arrays = {f["name"]: np.load(self.dir / f["file"], mmap_mode="r") for f in m["fields"]}

    def __len__(self):
        return int(self.indices.size)

    def __getitem__(self, i):
        j = int(self.indices[i])
        out = {}
        for name in self.fields:
            v = self.arrays[name][j]
            if np.ndim(v) == 0:
                out[name] = int(v)
            else:
                out[name] = np.array(v)  # 复制出 memmap，交给 collate
        return out


def _collate_numpy(batch):
    try:
        import torch
    except Exception as e:  # pragma: no cover
        raise RuntimeError("PyTorch is required for DataLoader benchmark") from e
    out = {}
    for k in batch[0].keys():
        vals = [b[k] for b in batch]
        if isinstance(vals[0], int):
            out[k] = torch.tensor(vals, dtype=torch.int64)
        else:
            out[k] = torch.from_numpy(np.stack(vals, axis=0))
    return out


def _build_cuda_features(batch, device):
    import torch
    parts = [
        batch["obs_hand"].float().reshape(batch["obs_hand"].shape[0], -1),
        batch["obs_unseen"].float().reshape(batch["obs_hand"].shape[0], -1),
        batch["obs_scalars"].float(),
        batch["obs_scores"].float(),
        batch["obs_discards"].float().reshape(batch["obs_hand"].shape[0], -1),
        batch["obs_drawn_rinshan"].float(),
        batch["obs_call"].float(),
        batch["obs_moves_len"].float().reshape(-1, 1),
    ]
    return torch.cat(parts, dim=1).to(device, non_blocking=True)


def bench_dataloader(packed_dir, split="train", batch_size=256, workers=4, batches=None,
                     device="auto", shuffle=True, warmup=2):
    import torch
    from torch.utils.data import DataLoader
    if device == "auto":
        device = "cuda" if torch.cuda.is_available() else "cpu"
    use_cuda = device.startswith("cuda") and torch.cuda.is_available()
    t0 = time.time()
    ds = PackedDataset(packed_dir, split)
    if len(ds) == 0:
        raise ValueError(f"empty split {split}")
    n_batches = (len(ds) + batch_size - 1) // batch_size
    if batches is None or batches <= 0 or batches > n_batches:
        batches = n_batches
    loader_kwargs = dict(
        batch_size=batch_size,
        shuffle=shuffle,
        num_workers=workers,
        collate_fn=_collate_numpy,
        pin_memory=use_cuda,
    )
    if workers > 0:
        loader_kwargs["persistent_workers"] = True
        loader_kwargs["prefetch_factor"] = 4

    # 在支持的 CUDA 环境中跑一个 dummy MLP 训练步，实测 DataLoader 是否能喂满 GPU；
    # 本机若为 CPU 版 torch，则只测纯读取吞吐。
    model = None
    optimizer = None
    if use_cuda:
        in_dim = 34 + 34 + 8 + 4 + 4 * 34 + 2 + 3 + 1
        model = torch.nn.Sequential(
            torch.nn.Linear(in_dim, 1024), torch.nn.ReLU(),
            torch.nn.Linear(1024, 1024), torch.nn.ReLU(),
            torch.nn.Linear(1024, 1024), torch.nn.ReLU(),
            torch.nn.Linear(1024, 4 * 34),
        ).to(device)
        optimizer = torch.optim.SGD(model.parameters(), lr=1e-3)

    loader = DataLoader(ds, **loader_kwargs)
    warm = min(warmup, max(0, batches - 1))
    if warm > 0:
        it = iter(loader)
        for _ in range(warm):
            next(it)
        measured = batches - warm
        t1 = time.time()
    else:
        it = iter(loader)
        measured = batches
        t1 = time.time()
    startup_seconds = t1 - t0
    seen = 0
    gpu_samples = []
    if use_cuda:
        try:
            torch.cuda.reset_peak_memory_stats()
        except Exception:
            pass
    for step in range(measured):
        batch = next(it)
        seen += int(batch["action_target"].shape[0])
        if use_cuda:
            x = _build_cuda_features(batch, device)
            target = batch["belief_counts"].float().reshape(x.shape[0], -1).to(device, non_blocking=True) / 4.0
            optimizer.zero_grad(set_to_none=True)
            out = model(x)
            loss = torch.nn.functional.mse_loss(out, target)
            loss.backward()
            optimizer.step()
            if step % 4 == 0:
                try:
                    if hasattr(torch.cuda, "utilization"):
                        gpu_samples.append(float(torch.cuda.utilization()))
                except Exception:
                    pass
    t2 = time.time()
    if use_cuda:
        try:
            torch.cuda.synchronize()
        except Exception:
            pass
    gpu_util = round(sum(gpu_samples) / len(gpu_samples), 1) if gpu_samples else None
    elapsed = max(1e-9, t2 - t1)
    res = {
        "packed_dir": str(Path(packed_dir).resolve()),
        "split": split,
        "samples_in_split": len(ds),
        "batch_size": batch_size,
        "workers": workers,
        "shuffle": shuffle,
        "measured_batches": measured,
        "measured_samples": seen,
        "seconds": round(elapsed, 4),
        "samples_per_sec": round(seen / elapsed, 1),
        "ns_per_sample": round(elapsed * 1e9 / max(1, seen), 1),
        "startup_seconds": round(startup_seconds, 4),
        "closed_loop_seconds": round(t2 - t0, 4),
        "device": device,
        "torch_cuda_available": bool(torch.cuda.is_available()),
        "gpu_dummy_model": bool(use_cuda),
        "gpu_utilization_pct": gpu_util,
    }
    return res


def main(argv=None):
    ap = argparse.ArgumentParser(description="P2 JSONL.gz -> compact binary memmap packer")
    ap.add_argument("run", nargs="?", help="采集运行名或目录")
    ap.add_argument("--out", default=None, help="输出目录（默认 <runDir>/packed）")
    ap.add_argument("--workers", type=int, default=min(8, os.cpu_count() or 4))
    ap.add_argument("--no-verify-source-sha", action="store_true")
    ap.add_argument("--bench", action="store_true", help="打包后跑 PyTorch DataLoader 吞吐测试")
    ap.add_argument("--bench-dir", default=None, help="只对已有 packed 目录跑基准")
    ap.add_argument("--split", default="train")
    ap.add_argument("--batch-size", type=int, default=256)
    ap.add_argument("--bench-workers", type=int, default=4)
    ap.add_argument("--bench-batches", type=int, default=0, help="0=整个 split")
    ap.add_argument("--device", default="auto")
    args = ap.parse_args(argv)
    if args.bench_dir:
        res = bench_dataloader(args.bench_dir, split=args.split, batch_size=args.batch_size,
                               workers=args.bench_workers, batches=args.bench_batches,
                               device=args.device)
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0
    if not args.run:
        ap.error("需要 run 或 --bench-dir")
    run_dir = resolve_run_dir(args.run)
    out_dir = Path(args.out).resolve() if args.out else run_dir / "packed"
    pack_run(run_dir, out_dir, workers=args.workers,
             verify_source_sha=not args.no_verify_source_sha)
    if args.bench:
        res = bench_dataloader(out_dir, split=args.split, batch_size=args.batch_size,
                               workers=args.bench_workers, batches=args.bench_batches,
                               device=args.device)
        print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
