"""GPU PPO trainer and four-seat, wall-clustered evaluation for Yihuang."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import time

import numpy as np

HERE = Path(__file__).resolve().parent
WIDTH, MAX = 65, 18


def dump(path, obj):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf8")
    tmp.replace(path)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def simulate(args, path, first, size, opponent="rules"):
    with TemporaryDirectory() as tmp:
        def work(i):
            start = first + size*i//args.workers
            stop = first + size*(i+1)//args.workers
            out = Path(tmp) / str(i)
            result = subprocess.run(["node", str(HERE/"worker.js"), args.mode, str(path),
                                     str(start), str(stop), str(out), args.tag, opponent],
                                    stdout=subprocess.PIPE, check=True, text=True)
            if args.mode == "train":
                return np.fromfile(out, "<f4").reshape(-1, 4+MAX*WIDTH), json.loads(result.stdout)
            return np.array(json.loads(out.read_text())), None

        with ThreadPoolExecutor(args.workers) as pool:
            blocks, stats = zip(*pool.map(work, range(args.workers)))
        return np.concatenate(blocks), stats


def arena(args):
    path = args.model
    report = dict(actor=digest(path), tag=args.tag, walls=args.walls, games=args.walls*4)
    for opponent in args.vs:
        print("arena", opponent, args.walls, flush=True)
        data, _ = simulate(args, path, 0, args.walls, opponent)
        def summarize(x):
            score = x[:, :, 0].mean(1)
            mean = score.mean()
            half = 1.96*score.std(ddof=1)/np.sqrt(len(score))
            a = x.sum(axis=(0,1))
            return dict(net=mean, ci95=[mean-half, mean+half], wins=int(a[1]),
                        deal_ins=int(a[2]), draws=int(a[3]), decisions=int(a[4]), ms=a[5]/a[4])
        report[opponent] = dict(all=summarize(data), dealer=summarize(data[:, :1]),
                                other=summarize(data[:, 1:]))
        print(report[opponent]["all"], flush=True)
        dump(args.out, report)


def train(args):
    import torch
    from torch import nn
    if not torch.cuda.is_available():
        raise RuntimeError("This run requires CUDA")
    torch.manual_seed(4127)
    torch.set_num_threads(2)
    device = torch.device("cuda")
    print(torch.cuda.get_device_name(), torch.__version__, torch.version.cuda, flush=True)
    actor = nn.Sequential(nn.Linear(WIDTH-1, 32), nn.ReLU(), nn.Linear(32, 16),
                          nn.ReLU(), nn.Linear(16, 1)).to(device)
    nn.init.zeros_(actor[-1].weight)
    nn.init.zeros_(actor[-1].bias)
    critic = nn.Sequential(nn.Linear((WIDTH-1)*2, 64), nn.ReLU(), nn.Linear(64, 32),
                           nn.ReLU(), nn.Linear(32, 1)).to(device)
    opt = torch.optim.Adam([dict(params=actor.parameters(), lr=0.0025),
                            dict(params=critic.parameters(), lr=0.003)], fused=True)
    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    run = dict(tag=args.tag, batch=args.batch, device=torch.cuda.get_device_name(),
               torch=str(torch.__version__), cuda=torch.version.cuda, prior=digest(HERE.parent/"v1.json"))
    path = out/"actor.json"
    state_path = out/"state.pt"
    done = 0
    if args.resume:
        # Early checkpoints used TorchVersion for the build number.
        with torch.serialization.safe_globals([torch.torch_version.TorchVersion]):
            saved = torch.load(state_path, map_location=device, weights_only=True)
        if dict(saved["run"], batch=args.batch) != run:
            raise ValueError("resume metadata mismatch")
        actor.load_state_dict(saved["actor"])
        critic.load_state_dict(saved["critic"])
        opt.load_state_dict(saved["opt"])
        torch.cuda.set_rng_state(saved["rng"].cpu())
        done = saved["done"]
    elif state_path.exists() or path.exists():
        raise ValueError("Use --resume or a new run directory")

    def export():
        model = dict(version="yh-ppo-v2", run=run, rounds=done,
                     layers=[dict(weight=l.weight.tolist(),bias=l.bias.tolist())
                             for l in actor if isinstance(l, nn.Linear)])
        dump(path, model)
        if done % (args.batch*5)==0 or done == args.rounds:
            dump(out/f"actor-{done}.json", model)
    if not args.resume or not path.exists() or json.loads(path.read_text())["rounds"] != done:
        export()
    while done < args.rounds:
        t0 = time.perf_counter()
        batch = min(args.rounds-done, args.batch)
        data, stats = simulate(args, path, done, batch)
        t1 = time.perf_counter()
        a = torch.from_numpy(data).to(device)
        n, labels, log_old, target = a[:, :4].T
        labels = labels.long()
        rows = a[:, 4:].reshape(-1, MAX, WIDTH)
        valid = torch.arange(MAX, device=device)[None, :] < n[:, None]
        prior, x = rows[:, :, 0], rows[:, :, 1:]
        # Mean and max pooling over all legal moves is independent of the sampled move.
        states = torch.cat([x.sum(1)/n[:, None], x.masked_fill(~valid[...,None], -1e4).amax(1)], 1)
        def logpi(idx):
            logits = prior[idx]+actor(x[idx]).squeeze(-1)
            return logits.masked_fill(~valid[idx], -1e9).log_softmax(1)

        with torch.no_grad():
            log0 = logpi(slice(None)).gather(1, labels[:, None]).flatten()
            drift = (log0-log_old).abs().max().item()
            if not drift < 0.001:
                raise ValueError(f"Node and CUDA sampling probabilities diverge: {drift}")
            adv = target - critic(states).flatten()
            adv = (adv-adv.mean()) / (adv.std()+1e-6)
        for epoch in range(4):
            for idx in torch.randperm(len(data),device=device).split(1024):
                logp = logpi(idx)
                lp = logp.gather(1, labels[idx,None]).flatten()
                ratio = (lp-log_old[idx]).exp()
                policy = -torch.minimum(ratio*adv[idx], ratio.clamp(0.8,1.2)*adv[idx]).mean()
                entropy = -(logp.exp()*logp).sum(1).mean()
                value = (target[idx]-critic(states[idx]).flatten()).square().mean()
                loss = policy + 0.5*value - 0.002*entropy
                opt.zero_grad(set_to_none=True)
                loss.backward()
                nn.utils.clip_grad_norm_(actor.parameters(), 0.5)
                nn.utils.clip_grad_norm_(critic.parameters(), 0.5)
                opt.step()
            with torch.no_grad():
                logdiff = logpi(slice(None)).gather(1, labels[:,None]).flatten()-log_old
                kl = (logdiff.exp()-1-logdiff).mean().item()
                if not np.isfinite(kl):
                    raise ValueError("non-finite update")
                if kl > 0.025:
                    break
        done += batch
        torch.save(dict(actor=actor.state_dict(), critic=critic.state_dict(), opt=opt.state_dict(),
                        rng=torch.cuda.get_rng_state(), done=done, run=run), out/"next.pt")
        (out/"next.pt").replace(state_path)
        export()
        record = {k:sum(s[k] for s in stats) for k in stats[0]}
        record.update(done=done, kl=round(kl,6), vloss=round(value.item(),5),
                      drift=drift, sim_sec=round(t1-t0,2), gpu_sec=round(time.perf_counter()-t1,2),
                      peak_mb=round(torch.cuda.max_memory_allocated()/2**20))
        with (out/"log.jsonl").open("a", encoding="utf8") as f:
            print(json.dumps(record), file=f)
        print(record,flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("mode",choices=["train","eval"])
    p.add_argument("--out",type=Path,required=True)
    p.add_argument("--tag",required=True)
    p.add_argument("--workers",type=int,default=6)
    p.add_argument("--rounds",type=int,default=10000)
    p.add_argument("--batch",type=int,default=500)
    p.add_argument("--resume",action="store_true")
    p.add_argument("--walls",type=int,default=2500)
    p.add_argument("--model",type=Path)
    p.add_argument("--vs",nargs="+",choices=["rules","v1"],default=["rules","v1"])
    args = p.parse_args()
    if args.mode=="train":
        train(args)
    else:
        if not args.model or args.walls<max(args.workers,2):
            p.error("provide --model and enough independent walls")
        arena(args)
