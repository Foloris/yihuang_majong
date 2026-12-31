'use strict';
/*
 * P3 模型的纯 JS 前向实现（仅 policy 输出，用于 512 牌山快评，无需额外依赖）。
 * 权重由 model.export_weights_for_js() 导出：model.json + weights.f32。
 * 与 PyTorch V3Net.forward 的 policy_logits 逐元素对齐（含按通道缩放）。
 */

const fs = require('node:fs');
const path = require('node:path');

function silu(v) {
  return v / (1 + Math.exp(-v));
}

class JSModel {
  constructor(exportDir) {
    const dir = path.resolve(exportDir);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'model.json'), 'utf8'));
    let f32;
    const qPath = path.join(dir, 'weights.i8');
    if (meta.weight_quantization === 'int8_per_tensor' && fs.existsSync(qPath)) {
      // P6-deploy: 纯 JS INT8 权重（部分张量保留 FP32），加载时反量化为 Float32Array。
      const raw = fs.readFileSync(qPath);
      let total = 0;
      for (const t of meta.tensors) total = Math.max(total, t.offset_floats + t.numel);
      f32 = new Float32Array(total);
      for (const t of meta.tensors) {
        const n = t.numel, off = t.offset_floats, bo = t.byte_offset;
        if (t.quantized) {
          const scale = t.scale;
          for (let i = 0; i < n; i++) f32[off + i] = raw.readInt8(bo + i) * scale;
        } else {
          for (let i = 0; i < n; i++) f32[off + i] = raw.readFloatLE(bo + i * 4);
        }
      }
    } else {
      const raw = fs.readFileSync(path.join(dir, 'weights.f32'));
      f32 = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
    }
    this.config = meta.config;
    this.tensors = {};
    for (const t of meta.tensors) {
      this.tensors[t.name] = {
        shape: t.shape,
        data: f32.subarray(t.offset_floats, t.offset_floats + t.numel)
      };
    }
    const c = this.config;
    this.L = c.seq_len || 34;
    this.C = c.in_channels;
    this.W = c.width;
    this.B = c.blocks;
    this.seHidden = c.se_hidden;
    this.gHidden = c.global_hidden;
    this.tHidden = c.tile_hidden;
    this.stem = this.tensors['stem_conv.weight'].data;
    this.tileFc = this.tensors['tile_fc.weight'];
    this.policyDiscard = this.tensors['policy_discard.weight'];
    this.meta = meta;
    // 首次调用时构建的加速缓存/缓冲区（避免每次前向分配数十个 Float32Array）
    this._fastInit = false;
    this._bnCache = {};
  }

  _ensureFast() {
    if (this._fastInit) return;
    const L = this.L, C = this.C, W = this.W;
    this._bufX = new Float32Array(C * L);
    this._bufH = new Float32Array(W * L);
    this._bufY = new Float32Array(W * L);
    this._bufT = new Float32Array(W * L);
    this._bufTile = new Float32Array(this.tHidden * L);
    this._bufDisc = new Float32Array(L);
    this._bufS = new Float32Array(W);
    this._bufA = new Float32Array(this.seHidden);
    this._bufGIn = new Float32Array(W * 2);
    this._bufGLin = new Float32Array(this.gHidden);
    this._bufCall = new Float32Array(4);
    this._fastInit = true;
  }

  _bnGet(prefix, C) {
    let c = this._bnCache[prefix];
    if (c) return c;
    const g = this.tensors[prefix + '.weight'].data;
    const b = this.tensors[prefix + '.bias'].data;
    const mean = this.tensors[prefix + '.running_mean'].data;
    const va = this.tensors[prefix + '.running_var'].data;
    const sc = new Float32Array(C);
    const sh = new Float32Array(C);
    for (let i = 0; i < C; i++) {
      const s = g[i] / Math.sqrt(va[i] + 1e-5);
      sc[i] = s;
      sh[i] = b[i] - mean[i] * s;
    }
    c = { sc, sh };
    this._bnCache[prefix] = c;
    return c;
  }

  _convK3Out(out, x, Cin, Cout, weight) {
    const L = this.L;
    out.fill(0);
    for (let co = 0; co < Cout; co++) {
      const ob = co * L;
      const wcb = co * Cin * 3;
      for (let ci = 0; ci < Cin; ci++) {
        const wi = wcb + ci * 3;
        const w0 = weight[wi], w1 = weight[wi + 1], w2 = weight[wi + 2];
        const ib = ci * L;
        out[ob] += w1 * x[ib] + w2 * x[ib + 1];
        let l = 1;
        for (; l + 3 < L - 1; l += 4) {
          const x0 = x[ib + l - 1], x1 = x[ib + l], x2 = x[ib + l + 1];
          const x3 = x[ib + l + 2], x4 = x[ib + l + 3], x5 = x[ib + l + 4];
          out[ob + l] += w0 * x0 + w1 * x1 + w2 * x2;
          out[ob + l + 1] += w0 * x1 + w1 * x2 + w2 * x3;
          out[ob + l + 2] += w0 * x2 + w1 * x3 + w2 * x4;
          out[ob + l + 3] += w0 * x3 + w1 * x4 + w2 * x5;
        }
        for (; l < L - 1; l++) {
          out[ob + l] += w0 * x[ib + l - 1] + w1 * x[ib + l] + w2 * x[ib + l + 1];
        }
        out[ob + L - 1] += w0 * x[ib + L - 2] + w1 * x[ib + L - 1];
      }
    }
  }

  _convK1Out(out, x, Cin, Cout, wT, bias) {
    const L = this.L;
    const weight = wT.data;
    const b = bias ? bias.data : null;
    for (let co = 0; co < Cout; co++) {
      const ob = co * L;
      const bv = b ? b[co] : 0;
      const wcb = co * Cin;
      for (let l = 0; l < L; l++) out[ob + l] = bv;
      for (let ci = 0; ci < Cin; ci++) {
        const w = weight[wcb + ci];
        const ib = ci * L;
        let l = 0;
        for (; l + 3 < L; l += 4) {
          out[ob + l] += w * x[ib + l];
          out[ob + l + 1] += w * x[ib + l + 1];
          out[ob + l + 2] += w * x[ib + l + 2];
          out[ob + l + 3] += w * x[ib + l + 3];
        }
        for (; l < L; l++) out[ob + l] += w * x[ib + l];
      }
    }
  }

  _affineInplace(arr, C, prefix, doSilu) {
    const L = this.L;
    const { sc, sh } = this._bnGet(prefix, C);
    if (doSilu) {
      for (let c = 0; c < C; c++) {
        const s = sc[c], h = sh[c];
        const base = c * L;
        for (let l = 0; l < L; l++) {
          const v = arr[base + l] * s + h;
          arr[base + l] = v / (1 + Math.exp(-v));
        }
      }
    } else {
      for (let c = 0; c < C; c++) {
        const s = sc[c], h = sh[c];
        const base = c * L;
        for (let l = 0; l < L; l++) arr[base + l] = arr[base + l] * s + h;
      }
    }
  }

  _seInplace(arr, C, L, prefix) {
    const W1 = this.tensors[prefix + '.fc1.weight'].data;
    const b1 = this.tensors[prefix + '.fc1.bias'].data;
    const W2 = this.tensors[prefix + '.fc2.weight'].data;
    const b2 = this.tensors[prefix + '.fc2.bias'].data;
    const hidden = this.seHidden;
    const s = this._bufS;
    const a = this._bufA;
    for (let c = 0; c < C; c++) {
      let sum = 0;
      const base = c * L;
      for (let l = 0; l < L; l++) sum += arr[base + l];
      s[c] = sum / L;
    }
    for (let j = 0; j < hidden; j++) {
      let v = b1[j];
      const row = j * C;
      for (let c = 0; c < C; c++) v += W1[row + c] * s[c];
      a[j] = v / (1 + Math.exp(-v));
    }
    for (let c = 0; c < C; c++) {
      let v = b2[c];
      const row = c * hidden;
      for (let j = 0; j < hidden; j++) v += W2[row + j] * a[j];
      const gate = 1 / (1 + Math.exp(-v));
      const base = c * L;
      for (let l = 0; l < L; l++) arr[base + l] *= gate;
    }
  }

  _linearOut(out, x, Din, wName, bName) {
    const Wm = this.tensors[wName].data;
    const b = this.tensors[bName].data;
    const Dout = b.length;
    for (let j = 0; j < Dout; j++) {
      let v = b[j];
      const row = j * Din;
      let i = 0;
      for (; i + 3 < Din; i += 4) {
        v += Wm[row + i] * x[i] + Wm[row + i + 1] * x[i + 1] +
          Wm[row + i + 2] * x[i + 2] + Wm[row + i + 3] * x[i + 3];
      }
      for (; i < Din; i++) v += Wm[row + i] * x[i];
      out[j] = v;
    }
  }

  _convK3(x, Cin, Cout, L, weight) {
    const out = new Float32Array(Cout * L);
    for (let co = 0; co < Cout; co++) {
      const ob = co * L;
      const wcb = co * Cin * 3;
      for (let ci = 0; ci < Cin; ci++) {
        const w0 = weight[wcb + ci * 3];
        const w1 = weight[wcb + ci * 3 + 1];
        const w2 = weight[wcb + ci * 3 + 2];
        const ib = ci * L;
        out[ob] += w1 * x[ib] + w2 * x[ib + 1];
        for (let l = 1; l < L - 1; l++) {
          out[ob + l] += w0 * x[ib + l - 1] + w1 * x[ib + l] + w2 * x[ib + l + 1];
        }
        out[ob + L - 1] += w0 * x[ib + L - 2] + w1 * x[ib + L - 1];
      }
    }
    return out;
  }

  _convK1(x, Cin, Cout, L, wT, bias) {
    const out = new Float32Array(Cout * L);
    const weight = wT.data;
    const b = bias ? bias.data : null;
    for (let co = 0; co < Cout; co++) {
      const ob = co * L;
      const bv = b ? b[co] : 0;
      for (let l = 0; l < L; l++) out[ob + l] = bv;
      const wcb = co * Cin;
      for (let ci = 0; ci < Cin; ci++) {
        const w = weight[wcb + ci];
        const ib = ci * L;
        for (let l = 0; l < L; l++) out[ob + l] += w * x[ib + l];
      }
    }
    return out;
  }

  _bn(x, C, L, prefix, doSilu) {
    const g = this.tensors[prefix + '.weight'].data;
    const b = this.tensors[prefix + '.bias'].data;
    const mean = this.tensors[prefix + '.running_mean'].data;
    const va = this.tensors[prefix + '.running_var'].data;
    const out = new Float32Array(C * L);
    for (let c = 0; c < C; c++) {
      const sc = g[c] / Math.sqrt(va[c] + 1e-5);
      const sh = b[c] - mean[c] * sc;
      const base = c * L;
      if (doSilu) {
        for (let l = 0; l < L; l++) {
          const v = x[base + l] * sc + sh;
          out[base + l] = v / (1 + Math.exp(-v));
        }
      } else {
        for (let l = 0; l < L; l++) out[base + l] = x[base + l] * sc + sh;
      }
    }
    return out;
  }

  _se(h, C, L, prefix) {
    const W1 = this.tensors[prefix + '.fc1.weight'].data;
    const b1 = this.tensors[prefix + '.fc1.bias'].data;
    const W2 = this.tensors[prefix + '.fc2.weight'].data;
    const b2 = this.tensors[prefix + '.fc2.bias'].data;
    const hidden = this.seHidden;
    const s = new Float32Array(C);
    for (let c = 0; c < C; c++) {
      let sum = 0;
      const base = c * L;
      for (let l = 0; l < L; l++) sum += h[base + l];
      s[c] = sum / L;
    }
    const a = new Float32Array(hidden);
    for (let j = 0; j < hidden; j++) {
      let v = b1[j];
      const row = j * C;
      for (let c = 0; c < C; c++) v += W1[row + c] * s[c];
      a[j] = v / (1 + Math.exp(-v));
    }
    const out = new Float32Array(C * L);
    for (let c = 0; c < C; c++) {
      let v = b2[c];
      const row = c * hidden;
      for (let j = 0; j < hidden; j++) v += W2[row + j] * a[j];
      const gate = 1 / (1 + Math.exp(-v));
      const base = c * L;
      for (let l = 0; l < L; l++) out[base + l] = h[base + l] * gate;
    }
    return out;
  }

  _linear(x, wName, bName) {
    const Wm = this.tensors[wName].data;
    const b = this.tensors[bName].data;
    const Dout = b.length;
    const Din = x.length;
    const out = new Float32Array(Dout);
    for (let j = 0; j < Dout; j++) {
      let v = b[j];
      const row = j * Din;
      for (let i = 0; i < Din; i++) v += Wm[row + i] * x[i];
      out[j] = v;
    }
    return out;
  }

  /** feat: Uint8Array(257*34) → Float32Array(38) policy logits（复用缓冲区加速版） */
  policyLogits(feat) {
    this._ensureFast();
    const L = this.L, C = this.C, W = this.W;
    const scale = this.tensors['input_scale'].data;
    const bias = this.tensors['input_bias'].data;
    const x = this._bufX;
    for (let ch = 0; ch < C; ch++) {
      const sc = scale[ch], bv = bias[ch];
      const base = ch * L;
      for (let l = 0; l < L; l++) x[base + l] = feat[base + l] * sc + bv;
    }
    const h = this._bufH;
    const y = this._bufY;
    const t = this._bufT;
    this._convK3Out(h, x, C, W, this.stem);
    this._affineInplace(h, W, 'stem_bn', true);
    for (let b = 0; b < this.B; b++) {
      const pre = `blocks.${b}`;
      this._convK3Out(y, h, W, W, this.tensors[pre + '.conv1.weight'].data);
      this._affineInplace(y, W, pre + '.bn1', true);
      this._convK3Out(t, y, W, W, this.tensors[pre + '.conv2.weight'].data);
      this._affineInplace(t, W, pre + '.bn2', false);
      this._seInplace(t, W, L, pre + '.se');
      const hl = h.length;
      for (let i = 0; i < hl; i++) {
        const v = h[i] + t[i];
        h[i] = v / (1 + Math.exp(-v));
      }
    }
    const tile = this._bufTile;
    this._convK1Out(tile, h, W, this.tHidden, this.tileFc, this.tensors['tile_fc.bias']);
    const tl = tile.length;
    for (let i = 0; i < tl; i++) tile[i] = silu(tile[i]);
    const disc = this._bufDisc;
    this._convK1Out(disc, tile, this.tHidden, 1, this.policyDiscard,
      this.tensors['policy_discard.bias']);
    const gIn = this._bufGIn;
    for (let c = 0; c < W; c++) {
      const base = c * L;
      let sum = 0;
      let mx = -Infinity;
      for (let l = 0; l < L; l++) {
        const v = h[base + l];
        sum += v;
        if (v > mx) mx = v;
      }
      gIn[c] = sum / L;
      gIn[W + c] = mx;
    }
    const gLin = this._bufGLin;
    this._linearOut(gLin, gIn, W * 2, 'global_fc.weight', 'global_fc.bias');
    for (let i = 0; i < gLin.length; i++) gLin[i] = silu(gLin[i]);
    const call = this._bufCall;
    this._linearOut(call, gLin, this.gHidden, 'policy_call.weight', 'policy_call.bias');
    const out = new Float32Array(38);
    out.set(disc, 0);
    out.set(call, 34);
    return out;
  }

  /** 完整个头输出（校验用） */
  fullLogits(feat) {
    const L = this.L;
    const C = this.C;
    const W = this.W;
    const scale = this.tensors['input_scale'].data;
    const bias = this.tensors['input_bias'].data;
    let x = new Float32Array(C * L);
    for (let ch = 0; ch < C; ch++) {
      const sc = scale[ch];
      const bv = bias[ch];
      const base = ch * L;
      for (let l = 0; l < L; l++) x[base + l] = feat[base + l] * sc + bv;
    }
    let h = this._convK3(x, C, W, L, this.stem);
    h = this._bn(h, W, L, 'stem_bn', true);
    for (let b = 0; b < this.B; b++) {
      const pre = `blocks.${b}`;
      let y = this._convK3(h, W, W, L, this.tensors[pre + '.conv1.weight'].data);
      y = this._bn(y, W, L, pre + '.bn1', true);
      y = this._convK3(y, W, W, L, this.tensors[pre + '.conv2.weight'].data);
      y = this._bn(y, W, L, pre + '.bn2', false);
      y = this._se(y, W, L, pre + '.se');
      for (let i = 0; i < h.length; i++) h[i] = silu(h[i] + y[i]);
    }
    let tile = this._convK1(h, W, this.tHidden, L, this.tileFc, this.tensors['tile_fc.bias']);
    for (let i = 0; i < tile.length; i++) tile[i] = silu(tile[i]);
    const discard = this._convK1(tile, this.tHidden, 1, L, this.policyDiscard,
      this.tensors['policy_discard.bias']);
    const dRon = this._convK1(tile, this.tHidden, 3, L, this.tensors['danger_ron.weight'],
      this.tensors['danger_ron.bias']);
    const dPts = this._convK1(tile, this.tHidden, 3, L, this.tensors['danger_pts.weight'],
      this.tensors['danger_pts.bias']);
    const belief = this._convK1(tile, this.tHidden, 4, L, this.tensors['belief_fc.weight'],
      this.tensors['belief_fc.bias']);
    const gIn = new Float32Array(W * 2);
    for (let c = 0; c < W; c++) {
      const base = c * L;
      let sum = 0;
      let mx = -Infinity;
      for (let l = 0; l < L; l++) {
        const v = h[base + l];
        sum += v;
        if (v > mx) mx = v;
      }
      gIn[c] = sum / L;
      gIn[W + c] = mx;
    }
    let g = this._linear(gIn, 'global_fc.weight', 'global_fc.bias');
    for (let i = 0; i < g.length; i++) g[i] = silu(g[i]);
    const call = this._linear(g, 'policy_call.weight', 'policy_call.bias');
    const policy = new Float32Array(38);
    policy.set(discard, 0);
    policy.set(call, 34);
    let v = this._linear(g, 'value_fc1.weight', 'value_fc1.bias');
    for (let i = 0; i < v.length; i++) v[i] = silu(v[i]);
    const value = this._linear(v, 'value_fc2.weight', 'value_fc2.bias')[0];
    let tp = this._linear(g, 'tenpai_fc1.weight', 'tenpai_fc1.bias');
    for (let i = 0; i < tp.length; i++) tp[i] = silu(tp[i]);
    const tenpai = this._linear(tp, 'tenpai_fc2.weight', 'tenpai_fc2.bias');
    let rt = this._linear(g, 'route_fc1.weight', 'route_fc1.bias');
    for (let i = 0; i < rt.length; i++) rt[i] = silu(rt[i]);
    const route = this._linear(rt, 'route_fc2.weight', 'route_fc2.bias');
    return { policy, value, danger_ron: dRon, danger_pts: dPts, belief, tenpai, route };
  }
}

module.exports = { JSModel };
