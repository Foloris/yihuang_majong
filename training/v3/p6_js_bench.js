'use strict';
/* P6 路线 B / 纯 JS 推理基准：单线程 policyLogits 延迟、进程 RSS、模型文件体积。 */
const fs = require('node:fs');
const path = require('node:path');
const { JSModel } = require('./model_js');

function arg(name, def = null) {
  const p = `--${name}=`;
  for (const a of process.argv.slice(2)) if (a.startsWith(p)) return a.slice(p.length);
  return def;
}

const modelDir = arg('model', 'training/.runs/p4-ppo-v1/export/final');
const outPath = arg('out');
const reps = Number(arg('reps', '100'));
const feat = new Uint8Array(257 * 34);
for (let i = 0; i < feat.length; i++) feat[i] = (i * 37 + 11) & 255;

const tLoad0 = process.hrtime.bigint();
const model = new JSModel(path.resolve(modelDir));
const loadMs = Number(process.hrtime.bigint() - tLoad0) / 1e6;
const memAfterLoad = process.memoryUsage();

// warmup
for (let i = 0; i < 5; i++) model.policyLogits(feat);
const times = [];
for (let i = 0; i < reps; i++) {
  const t0 = process.hrtime.bigint();
  model.policyLogits(feat);
  times.push(Number(process.hrtime.bigint() - t0) / 1e6);
}
times.sort((a, b) => a - b);
const memAfter = process.memoryUsage();

let fileBytes = 0;
for (const f of fs.readdirSync(path.resolve(modelDir))) {
  const p = path.join(path.resolve(modelDir), f);
  if (fs.statSync(p).isFile()) fileBytes += fs.statSync(p).size;
}

const out = {
  model_dir: modelDir,
  file_mb: Number((fileBytes / 1048576).toFixed(3)),
  load_ms: Number(loadMs.toFixed(2)),
  latency_ms_mean: Number((times.reduce((a, b) => a + b, 0) / times.length).toFixed(3)),
  latency_ms_p50: Number(times[Math.floor(times.length / 2)].toFixed(3)),
  latency_ms_p95: Number(times[Math.max(0, Math.floor(times.length * 0.95) - 1)].toFixed(3)),
  latency_ms_p99: Number(times[Math.max(0, Math.floor(times.length * 0.99) - 1)].toFixed(3)),
  rss_mb_after_load: Number((memAfterLoad.rss / 1048576).toFixed(1)),
  rss_mb_after_bench: Number((memAfter.rss / 1048576).toFixed(1)),
  heap_used_mb: Number((memAfter.heapUsed / 1048576).toFixed(1)),
  external_mb: Number((memAfter.external / 1048576).toFixed(1)),
  threads: 'Node 单线程 JS 推理（2C2G 场景单线程，不依赖 GPU）',
};
const text = JSON.stringify(out, null, 2);
if (outPath) {
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(path.resolve(outPath), text);
}
console.log(text);
