"""Freeze the best worst-opponent development score BEFORE calling verify.py."""
import argparse
import json
from pathlib import Path
import shutil

from run import digest, dump

CHECKS = [0, 10000, 25000, 50000, 75000, 100000]


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def freeze(root, out, summary, label):
    rows = []
    ref = None
    for n in CHECKS:
        model = root / f"actor-{n}.json"
        metrics = read(root / f"{label}-{n}.json")
        assert digest(model) == metrics["actor"] and read(model)["rounds"] == n
        if ref is None:
            ref = (metrics["tag"], metrics["walls"])
        assert ref == (metrics["tag"], metrics["walls"])
        rows.append(dict(rounds=n, sha256=metrics["actor"],
                         rules=metrics["rules"]["all"]["net"], v1=metrics["v1"]["all"]["net"]))
    best = max(rows, key=lambda r: min(r["rules"], r["v1"]))
    chosen = root / ("actor-%d.json" % best["rounds"])
    if out.exists() and digest(out) != best["sha256"]:
        raise FileExistsError("use a fresh model path")
    logs = [json.loads(line) for line in (root/"log.jsonl").read_text().splitlines()]
    totals = {k:sum(line[k] for line in logs) for k in ("rounds","self","rules","v1","samples")}
    assert totals["rounds"] == logs[-1]["done"] == CHECKS[-1]
    report = dict(run=read(chosen)["run"], selected=best, training=totals,
                  updates=len(logs), peak_mb=max(r["peak_mb"] for r in logs),
                  max_drift=max(r["drift"] for r in logs),
                  dev_tag=ref[0], walls=ref[1], dev=rows)
    shutil.copyfile(chosen, out)
    dump(summary,report)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("run", type=Path)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--summary", type=Path, required=True)
    p.add_argument("--label", default="dev1")
    args = p.parse_args()
    freeze(args.run, args.out, args.summary, args.label)
