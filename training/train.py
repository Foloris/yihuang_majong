"""Train a masked action scorer on the binary output from sim.js."""
import argparse
import copy
import json
from pathlib import Path

import numpy as np
import torch
from torch import nn

parser = argparse.ArgumentParser()
parser.add_argument("data", type=Path)
parser.add_argument("--out", type=Path, default=Path(__file__).with_name("v1.json"))
parser.add_argument("--epochs", type=int, default=16)
args = parser.parse_args()
torch.manual_seed(2026)
torch.set_num_threads(4)
device = "cuda" if torch.cuda.is_available() else "cpu"

data = np.fromfile(args.data, dtype="<f4")
indices = []
offset = 0
while offset < data.size:
    game, n, label, call = map(int, data[offset:offset+4])
    assert 0 <= label < n <= 20
    indices.append((game, n, label, call, offset+4))
    offset += 4 + n*31
assert offset == data.size
games = game + 1
x = np.zeros((len(indices), max(r[1] for r in indices), 31), dtype=np.float32)
for i, (_, n, _, _, pos) in enumerate(indices):
    x[i, :n] = data[pos:pos+n*31].reshape(n, 31)
del data
x = torch.from_numpy(x).to(device)
game, n, y, call, _ = torch.tensor(indices, device=device).T
mask = torch.arange(x.size(1), device=device)[None, :] < n[:, None]
train = torch.where(game < games*8//10)[0]
dev = torch.where((game >= games*8//10) & (game < games*9//10))[0]
test = torch.where(game >= games*9//10)[0]
print(device, games, 'games', len(train), len(dev), len(test), flush=True)
net = nn.Sequential(nn.Linear(31, 32), nn.ReLU(), nn.Linear(32, 16), nn.ReLU(), nn.Linear(16, 1)).to(device)
opt = torch.optim.AdamW(net.parameters(), lr=0.005)
loss = nn.CrossEntropyLoss()


def logits(idx):
    return net(x[idx]).squeeze(-1).masked_fill(~mask[idx], -torch.inf)


@torch.no_grad()
def evaluate(idx):
    pred = logits(idx)
    correct = pred.argmax(1) == y[idx]
    types = x[idx, y[idx], :8].argmax(1)
    metrics = {"loss": loss(pred, y[idx]).item()}
    groups = {"all": n[idx] > 0, "turn": call[idx] == 0, "response": call[idx] == 1}
    for j, kind in enumerate(["discard", "ankan", "kakan", "pon", "kan", "skip", "ron", "tsumo"]):
        groups[kind] = types == j
    for key, select in groups.items():
        metrics[key] = [int(correct[select].sum()), int(select.sum())]
    return metrics


best_loss = float("inf")
for epoch in range(1, args.epochs+1):
    for idx in train[torch.randperm(len(train), device=device)].split(512):
        opt.zero_grad()
        loss(logits(idx), y[idx]).backward()
        opt.step()
    metrics = evaluate(dev)
    print(epoch, round(metrics["loss"], 4), metrics["all"], flush=True)
    if metrics["loss"] < best_loss:
        best_loss, best_epoch = metrics["loss"], epoch
        best_state = copy.deepcopy(net.state_dict())
net.load_state_dict(best_state)
report = {"games": games, "split": [games*8//10, games*9//10, games],
          "best_epoch": best_epoch, "test": evaluate(test)}
print(report)
layers = [{"weight": m.weight.tolist(), "bias": m.bias.tolist()} for m in net if isinstance(m, nn.Linear)]
args.out.write_text(json.dumps({"version": "yh-bc-v1", "layers": layers, "report": report}), encoding="utf8")
