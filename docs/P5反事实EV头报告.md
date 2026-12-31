# 宜黄麻将 AI V3 — P5 关键局面反事实采样与逐动作 EV 头报告（试点）

日期：2026-12-30  
产物目录：`training/.runs/p5-ev/`  
教师模型：`training/.runs/p4-ppo-v1/ckpt/final.pt` / `export/g300000`（P4 最终 30 万局模型）  
说明：本轮按用户“先进行P5”要求，在不改动旧模型/线上代码、不部署的前提下，完成 P5 完整工程管线、10,000 关键局面反事实采样与 EV 头试点训练。

## 1. 目标与合规约束

- P5 目标：为复盘提供“这一手预计亏多少分（EV）”的能力。本轮从 P4 自博弈中抽取 **10,000 个关键局面**，对候选动作使用**成对随机牌山**在 GPU 上模拟后续真实净得分，再训练**独立逐动作 EV 头**。
- 合规：
  - 奖励/目标只用规则真实结算净得分 `delta`（训练归一化 `delta/6`，报告换算为分 ×6），无人工放铳/听牌/副露/路线奖励塑形。
  - EV 头训练输入只使用 `encode.js` 的 257×34 公开可见特征（以及公开合法动作 mask/候选动作 ID），不读取隐藏手牌/未来牌山/对手私有状态；策略头与主干冻结，EV 头独立。
  - 不修改 `training/v1.json`、`training/rl/v2.json`、`training/.runs/p3-resume-v3/`、`training/.runs/p4-ppo-v1/`、`training/.runs/p4-eval/`；所有新产物写入 `training/.runs/p5-ev/`。
  - 未替换线上 2C2G 服务或前端 `v2.json`，未进行任何部署。

## 2. 关键局面抽取（阶段 1）

实现：`training/v3/p5_extract.js` + `p5_common.js`  
数据：`training/.runs/p5-ev/dataset/{keys.jsonl,keys_feats.u8,keys_masks.u8,dataset_summary.json}`

- 采样来源：使用 P4 最终 JS 模型 (`export/g300000`) 进行 **800 局 4 席纯自博弈**，每步按策略分布 `temp=1.0` 抽样；种子 `20261510`；12 workers；耗时 138.6s。
- 从候选池 13,418 个关键决策中按类别配额抽取 **10,000 个**（覆盖全部 800 个基础对局；每 key 平均已有 20.68 个前置非强制动作）。
- 覆盖类别（允许同一状态属于多个标记）：
  - 碰/不碰（`pon`，call_wait 含 pon 决策）：1,554 个标记（bucket 1,553）
  - 平胡 vs 十三烂转换（`route`，门清且 std≤3、lan≤5）：3,000 个标记（bucket 3,000）
  - 高危攻防（`danger`，对手≥2 副露或中盘对手有副露）：2,991 个标记（bucket 2,661）
  - 不确定/接近（`uncertain`，合法动作 top1-top2 概率差 <0.12）：1,717 个标记（bucket 1,139）
  - 胡/过（`win_skip`）645 个标记（bucket 529）
  - 普通/兜底（`generic`）7,918 个标记（bucket 1,118）
- 每个 key 保存：公开特征 `feat`（257×34 uint8）、合法动作 mask(38)、候选动作 ID、基础对局种子、此前非强制动作序列；后续重放会校验特征哈希与 mask 完全一致，10,000 个 key 全部通过（若不一致 worker 直接报错）。
- 候选动作：出牌决策取 P4 policy 概率最高的前 3 个不同牌种，高危状态额外补充一个“现物/公开可见最安全”替代；碰/过决策保留 pon/ron/kan/skip 组合（最多 4 个）。10,000 key 平均候选数 **3.11**。

## 3. GPU 成对随机牌山反事实模拟（阶段 2）

实现：`training/v3/p5_cf_worker.js`（12 个 Node 进程负责重放/规则/编码）+ `training/v3/p5_ev_gpu.py`（单卡 GPU BF16 批量 greedy 推理）  
数据：`training/.runs/p5-ev/cf/{cf_targets.jsonl,cf_summary.json}`

- 方案：
  - 对每个关键局面精确重放基础对局（只重放已记录动作，不用模型），克隆完整局面；
  - 对每个 `(key, pair)` 将剩余 `liveWall` 用确定性种子洗牌，**同一 key 同一 pair 的所有候选动作共享完全相同的随机牌山顺序**（成对/共同随机数方差缩减）；
  - 候选动作在根节点应用后，后续所有座位使用 P4 final 的确定性 greedy policy 推进，直到真实规则结算；
  - 记录目标 `delta`（模型所在座位真实净得分，单位：分；训练时 `/6`）。
- 规模与实测：
  - keys = **10,000**；pairs = **2**（每局面 2 条成对随机牌山）；候选动作组合总任务 **62,246** 个；
  - 成功回放 **62,246 行**（`rows == jobs_expected`，无缺失），GPU 推理决策 **1,520,931** 次；
  - 12 workers × 32 slots；GPU batches 23,604；总耗时 **487.9s（8.13 分钟）**，其中 GPU 推理 425.9s；
  - GPU 显存未触及限制（与 P4 相同 457MB 级别，8GB 卡余量充足）；输出目标文件约 62,246 行。
- 目标统计与噪声（重要限制）：
  - 同一 `(key, cand)` 两条随机牌山绝对差均值 **2.39 分**；同一 key 候选动作均值极差平均 **1.95 分**；
  - 使用全部 10,000 key 计算 split-half（pair0 vs pair1）候选两两排序一致率仅 **58.1%**（n=7,810 个满足两侧差距≥0.5 分的比较）→ 说明 **每局面仅 2 条随机牌山时，单动作 EV 标签噪声很大**，任何 EV 头都会受此噪声上限约束。
- 说明：当前模拟保持基础对局中对手真实暗手（不用于 EV 头输入），只随机化剩余牌山顺序；这是与“成对随机牌山”一致的实现。若需要更严格的隐藏牌后验采样，可在后续 P5b 扩展为同时重采样对手暗手。

## 4. 独立逐动作 EV 头训练（阶段 3）

实现：`training/v3/ev_head.py` + `p5_train_ev.py`  
checkpoint：`training/.runs/p5-ev/ev_head/ev_head.pt`（绝对 EV 版）、`training/.runs/p5-ev/ev_head_centered/ev_head.pt`（状态内中心化动作优势版）  
指标：`ev_head/ev_metrics.json`、`ev_head_centered/ev_metrics.json`

### 4.1 模型与训练设置

- 主干：加载 P4 `V3Net`，全程 `net.eval()` 冻结，不更新任何参数；缓存 `tile_fc+SiLU` 的 `(B,64,34)` 与 `global_fc+SiLU` 的 `(B,256)` 公开特征。
- EV 头：`ActionEVHead`，**18,821 参数**：
  - 出牌 34 个动作：`Conv1d(64→32,1)→SiLU→Conv1d(32→1,1)` 每牌种输出 EV；
  - 碰/杠/胡/过 4 个动作：`Linear(256→64)→SiLU→Linear(64→4)`；
  - 输出 38 维，独立于 policy head。
- 数据：10,000 valid keys，训练/验证按 `gameSeed` 稳定 CRC32 取 10% 分组（9,088 train / 912 val），避免同局状态跨 split；损失为在候选动作上掩码的 SmoothL1（beta=0.25，归一化 delta/6）；160 epochs，batch 256，AdamW lr 1e-3，训练约 34~36s；冻结主干特征缓存约耗时数十秒。
- 两个目标：
  - 绝对 EV 版：直接回归每动作 `delta/6`；
  - 中心化动作优势版（`--center-targets`）：逐状态对候选动作目标去均值，训练相对优势；用于比较动作时不受巨大的状态级分数方差干扰（EV 差值/top action 与绝对版等价，报告显示绝对 EV 需再加状态基线）。

### 4.2 验证集（912 keys，未见基础对局）结果

| 指标 | 绝对 EV 版 | 中心化动作优势版 | 解释 |
|---|---:|---:|---|
| 候选动作 MAE | **1.515 分** | **0.797 分**（直接预测 0 基线为 0.782 分） | 中心化后绝对误差下降但仍与“预测 0”持平 |
| RMSE | 2.012 分 | 1.170 分 | — |
| Pearson 相关 | 0.228 | 0.181 | 动作级相关性弱 |
| 校准斜率（预测→目标） | 0.706 | 0.607 | 明显欠拟合/收缩 |
| 候选动作 pairwise 排序准确率 | 53.67%（n=1,757） | **56.11%（n=1,750）** | 接近 2 牌山标签 split-half 上限 58.1%，仅略优于随机 |
| 候选集内 top-1 动作准确率（±0.05 分） | 60.09%（n=912） | 61.18%（n=912） | 候选平均 3.11 个，仍属较弱 |
| 训练集 pairwise 准确率 | 56.93% | 60.65% | 训练集也未达到强拟合 |
| 教师 P4 选择 vs 候选最优 target 平均 EV gap | 0.788 分（oracle） | 0.788 分（oracle） | 受 2 牌山噪声影响，此 oracle 仅参考 |
| EV 头估计的该 gap 均值 | 0.124 分 | 0.088 分 | 严重低估，不能直接当作真实 EV 损失展示 |

### 4.3 结论（如实）

1. P5 全链路已打通：10,000 关键局面 → 62,246 条成对随机牌山 GPU 反事实模拟（1.52M 决策，8.13min）→ 独立逐动作 EV 头训练完成；无隐藏信息输入、无旧模型改动。
2. **当前 EV 头精度不足以在复盘界面直接显示“这一手亏了多少分”**：中心化版 pairwise 仅 56.1%，且候选 action gap 明显被低估；绝对值 MAE 1.5 分也偏大。主要瓶颈不是算力而是 **每个局面仅 2 条随机牌山的标签噪声（split-half 上限 58.1%）**，其次是 P4 主干特征对反事实 EV 的表征有限与 EV 头容量较小。
3. 若需要达到可展示精度，建议 P5b：
   - 将每 key 随机牌山从 2 增至 **8~16 对**（按已实测 2 对/10k key=8.13min 线性估算约 **33~65 分钟**，远低于原 2~4 小时估算），并按状态中心化/成对差分优势训练；
   - 可同时重采样对手暗手（保持公开可见信息一致）做后验平均，进一步降低方差；
   - 扩容 EV 头（引入 global 上下文条件化每张牌的 Conv/MLP）并做 1,000~2,000 牌山复盘抽查校准；推荐在 P6/P7 主任务之后再决定是否启动 P5b。
4. 当前 P5 结果仅作为内部研究与试点产物，**不接入线上复盘、不部署、不改 policy**。

## 5. 产物与复现命令

- 抽取：`node training/v3/p5_extract.js --model=training/.runs/p4-ppo-v1/export/g300000 --games=800 --workers=12 --seed=20261510 --target=10000 --out=training/.runs/p5-ev/dataset`
- 反事实模拟：`$env:PYTHONPATH='C:\Users\13879\.cache\torch_cu126'; python training/v3/p5_ev_gpu.py --keys=training/.runs/p5-ev/dataset/keys.jsonl --feats=training/.runs/p5-ev/dataset/keys_feats.u8 --out=training/.runs/p5-ev/cf --model=training/.runs/p4-ppo-v1/ckpt/final.pt --workers=12 --slots=32 --pairs=2`
- 训练 EV 头：`python training/v3/p5_train_ev.py --dataset=training/.runs/p5-ev/dataset --targets=training/.runs/p5-ev/cf/cf_targets.jsonl --teacher=training/.runs/p4-ppo-v1/ckpt/final.pt --out=training/.runs/p5-ev/ev_head_centered --epochs=160 --batch-size=256 --lr=1e-3 --seed=20261510 --center-targets`
- 产物：
  - `training/.runs/p5-ev/dataset/`（10,000 key 特征/掩码/元数据）
  - `training/.runs/p5-ev/cf/cf_targets.jsonl`（62,246 条 target）、`cf_summary.json`
  - `training/.runs/p5-ev/ev_head/ev_head.pt` + `ev_metrics.json`（绝对 EV）
  - `training/.runs/p5-ev/ev_head_centered/ev_head.pt` + `ev_metrics.json`（中心化动作优势）
  - 代码：`training/v3/p5_common.js`、`p5_extract.js`、`p5_cf_worker.js`、`p5_ev_gpu.py`、`ev_head.py`、`p5_train_ev.py`
- 下一步待办（按原任务）：任务 1 多风格桌补测、任务 2 P6 路线 A/B 新基准、任务 3 P7 合并验收报告；P5b 多牌山加强版需用户确认后执行。
