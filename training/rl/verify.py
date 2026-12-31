"""Evaluate one frozen actor against both opponents. No training or model selection here."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import numpy as np

from run import HERE, digest, dump


def measure(model, opponent, tag, groups, length, workers):
    with TemporaryDirectory() as tmp:
        def work(i):
            out = Path(tmp)/f"{i}.json"
            subprocess.run(["node", str(HERE/"match.js"), str(model), opponent, tag,
                            str(groups*i//workers), str(groups*(i+1)//workers),
                            str(length), str(out)], check=True)
            return json.loads(out.read_text(encoding='utf8'))
        with ThreadPoolExecutor(workers) as pool:
            walls = [g for chunk in pool.map(work, range(workers)) for g in chunk]
    assert len(walls) == groups
    assert all(len(g) == 4 and all(len(s) == length for s in g) for g in walls)
    games = [r for g in walls for s in g for r in s]
    latencies = [us for r in games for us in r["latencies"]]
    # 同组内四席及多局序列相关，仅在组之间估计抽样误差。
    def aggregate(dealer=None):
        sums = []
        for wall in walls:
            rows = [r for seat in wall for r in seat if dealer is None or r["dealer"] == dealer]
            sums.append([len(rows)] + [sum(r[key] for r in rows)
                                      for key in ("net","hu","kan","burn","win","tsumo","loss","draw")])
        values = np.array(sums)
        count, net, hu, kan, burn, win, tsumo, loss, draw = map(int, values.sum(0))
        mean = net/count
        influence = values[:, 1] - mean*values[:, 0]
        se = influence.std(ddof=1)*np.sqrt(groups)/count
        return dict(rounds=count, net=mean, ci95=[mean-1.96*se,mean+1.96*se],
                    hu=hu/count, kan=kan/count, burn=burn/count,
                    wins=win, tsumo=tsumo, deal_ins=loss, draws=draw)
    return dict(tag=tag, groups=groups, length=length, all=aggregate(),
                dealer=aggregate(True), other=aggregate(False),
                patterns=dict(Counter(r["hand"] for r in games if r["win"])),
                decisions=len(latencies), latency_ms=np.mean(latencies)/1000,
                p95_ms=np.percentile(latencies, 95)/1000,
                group_net=[sum(r["net"] for s in g for r in s) for g in walls])


def validate(args):
    frozen = json.loads(args.model.read_text(encoding='utf8'))
    report = dict(actor=digest(args.model), training=frozen["rounds"],
                  prior=digest(HERE.parent/"v1.json"),
                  engine=digest(HERE.parents[1]/"js/yihuang.js"))
    if frozen["run"]["prior"] != report["prior"] or args.tag == frozen["run"]["tag"]:
        raise ValueError("wrong prior or seed collision")
    for opponent in ["rules", "v1"]:
        report[opponent] = {}
        for stage, n, length in [("single", args.walls, 1), ("match", args.matches, 8)]:
            if not n:
                continue
            if n < 2:
                raise ValueError("at least two independent groups required")
            print(opponent, stage, n, flush=True)
            data=measure(args.model,opponent,args.tag+'-'+stage,n,length,args.workers)
            if digest(args.model) != report["actor"]:
                raise ValueError("actor changed during evaluation")
            print(data["all"],flush=True)
            report[opponent][stage] = data
            dump(args.out, report)


if __name__ == "__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--model",type=Path,required=True)
    p.add_argument("--tag",required=True)
    p.add_argument("--out",type=Path,required=True)
    p.add_argument("--walls",type=int,default=2500)
    p.add_argument("--matches",type=int,default=128)
    p.add_argument("--workers",type=int,default=8)
    validate(p.parse_args())
