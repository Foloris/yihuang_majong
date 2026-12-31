# 宜黄麻将强化学习

在项目根目录执行下列命令。游戏引擎和采样器用 Node.js，训练用装有 NumPy 和支持 CUDA 的 PyTorch 的 Python。只评估已导出的权重无需 PyTorch。命令中的 `python` 指向所需环境。首次实测使用本机已有的 Python 3.12 和 PyTorch 2.6.0+cu124，训练命令在 CUDA 不可用时会停止。

## 从头训练和复现

```powershell
node tests/yihuang.test.js
node --test tests/room.test.js tests/policy.test.js tests/rl.test.js
node training/rl/check.js 10000
$run = "training/.runs/reproduction"
python -B training/rl/run.py train --out $run --tag yh-ppo-train-20261227 --workers 8 --batch 500 --rounds 10000
python -B training/rl/run.py train --out $run --tag yh-ppo-train-20261227 --workers 10 --batch 1000 --rounds 100000 --resume
```

每批保存一次 `state.pt`，包含策略网络、价值网络、优化器、CUDA 随机状态和完成局数。重启中断的训练时保持原路径和训练标签，添加 `--resume`。`--rounds` 是目标总局数。仅加载自己生成的检查点。完整批次间可以改变采样进程数，改变每批局数会影响优化轨迹。若机器同时运行游戏，可调低 `--workers`。不同 GPU 或运行库下的浮点结果可能不同。

每 5 批保存一份推理权重，最终批也保存。训练样本在进程临时目录中分批生成，读完清理。训练目录不进入版本控制。

## 开发集选版

```powershell
foreach ($step in 0,10000,25000,50000,75000,100000) {
  python -B training/rl/run.py eval --workers 6 --model "$run/actor-$step.json" --walls 512 --tag yh-ppo-dev1 --out "$run/dev1-$step.json"
}
python -B training/rl/freeze.py $run --out "$run/frozen.json" --summary "$run/dev.json"
```

对每个版本取两种对手中较低的每局净分，选该值最高的版本。相同时取更早的版本。开发集上测试的 0 局版本使用首版策略先验和零初始化的输出层。验收前核对各次评测的权重摘要和开发集标签。

## 冻结后独立验收

```powershell
python -B training/rl/verify.py --model training/rl/v2.json --out "$run/validation.json" --tag yh-ppo-held-20261227-a --walls 2500 --matches 128 --workers 10
```

以上命令用于重放本次冻结版本的验收。单独运行时先建立 `$run` 目录。对自己训练的新版本，改用 `--model "$run/frozen.json"`，并给 `--tag` 指定未用过的标签。后续调参不能重用已经看过的验收结果选版本。

每桌 1 个候选对 3 个同类基准。基准为规则引擎自带启发式电脑（rules）或首版行为克隆模型（v1）。同一牌山分别让候选坐四席。单局验收每类对手 2,500 组共 10,000 局。连局验收另取 128 组牌山序列，每组轮换四席，每席连续八局，按引擎实际输赢和流局规则选下一庄，总计每类 4,096 局。独立样本单位为整组牌山或序列。平均净分按实际局数加权，近似 95% 区间用每组净分与局数的聚类标准误计算。JSON 中的 group_net 保留每组净分总和，可复算主指标。推理延迟仅统计候选的 Node.js 决策调用。

## 实现与边界

- `actor.js` 固定首版网络，先取相对最优动作的分数差，乘 0.55 后最低截为 −5，再加上训练得到的修正分数。使用相同牌种去重的合法候选，固定有胡必胡。无选择的动作不进入梯度更新。
- 策略网络为 64 → 32 → 16 → 1。输入含原有 31 个特征，以及未见和牌张数、估计牌值、同门集中度、相邻牌、各家最近弃牌和公开副露统计、应答来源等。弃牌按顺序提取统计量。未见张数可能包含对手手中的牌。特征不读取未来牌山、对手暗手或对手未公开的应答。
- 价值网络使用合法候选特征的均值和最大值，结构为 128 → 64 → 32 → 1。训练从最终净分中扣除本席行动前已经入账的分数，再除以 6。即时杠分和烧庄不重复计分。优势为该回报减去更新前的价值预测，在同一批内标准化。
- `worker.js` 按 2∶1∶1 混合四席当前策略自博弈、单席对规则电脑、单席对 V1。只训练当前策略的动作。训练按概率采样，评估按最高分行动。每批在 GPU 上复算采样概率，并检查与 Node 模拟器的偏差。PPO 裁剪幅度 0.2，每批最多 4 轮，近似 KL 超过 0.025 时提前结束该批更新。
- `match.js` 通过正式引擎的 stepAI 打完对局，模型推理出错直接报错。每局检查 136 张实体牌、零和、逐席分差和累计分数。回放和线上服务没有切换。加载 V2 需要本目录的 actor.js、v2.json 和原有的 ../policy.js、../v1.json。

验收结果保存在 [验收明细](../../docs/ppo-validation.json)，开发集结果保存在 [选版记录](../../docs/ppo-dev.json)。运行 `python -B training/rl/report.py` 将根据这两份结果和冻结权重重新生成 [中文报告](../../docs/V2强化学习实测.md)。

## 本地调用

```js
const {Game} = require('./js/yihuang');
const {choose} = require('./training/rl/actor');
const model = require('./training/rl/v2.json');
const g = new Game({humanSeats: [], aiPolicy: {model, choose}});
while (g.phase !== 'ROUND_END') g.stepAI();
console.log(g.lastRoundResult.deltas);
```
