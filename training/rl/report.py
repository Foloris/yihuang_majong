"""Build the human-readable experiment note from frozen and held-out metrics."""
from pathlib import Path
import json
from run import HERE, digest

DOCS = HERE.parents[1] / 'docs'
dev = json.loads((DOCS / 'ppo-dev.json').read_text(encoding='utf8'))
val = json.loads((DOCS / 'ppo-validation.json').read_text(encoding='utf8'))
assert val['actor'] == dev['selected']['sha256'] == digest(HERE/'v2.json')
assert val['prior'] == dev['run']['prior'] == digest(HERE.parent/'v1.json')
assert val['engine'] == digest(HERE.parents[1]/'js/yihuang.js')
opponents = [('rules','原规则电脑'),('v1','首版电脑 V1')]
tr = dev['training']
winner = dev['selected']['rounds']
results, details, timings, growth = [], [], [], []
for row in dev['dev']:
    growth.append(f"| {row['rounds']:,} | {row['rules']:+.3f} | {row['v1']:+.3f} |")
for key, label in opponents:
    for stage, scenario in [('single','单局轮座'), ('match','8 局轮庄')]:
        test = val[key][stage]
        assert test['tag'] not in [dev['dev_tag'],dev['run']['tag']]
        a = test['all']
        n = a['rounds']
        assert n == test['length']*test['groups']*4
        assert abs(sum(test['group_net'])/n - a['net']) < 1e-9
        assert abs(a['hu']+a['kan']+a['burn']-a['net']) < 1e-9
        assert test['dealer']['rounds'] + test['other']['rounds'] == n
        left, right = a['ci95']
        results.append(f"| {label} | {scenario} | {n:,} | {a['net']:+.3f} | [{left:+.3f}, {right:+.3f}] | "
                       f"{a['wins']/n:.2%} | {a['deal_ins']/n:.2%} | {a['draws']/n:.2%} |")
    t = val[key]['single']
    a = t['all']
    details.append(f"| {label} | {t['dealer']['net']:+.3f} | {t['other']['net']:+.3f} | "
                   f"{a['hu']:+.4f} | {a['kan']:+.4f} | {a['burn']:+.4f} | {a['tsumo']:,} |")
    timings.append(f"| {label} | {t['decisions']:,} | {t['latency_ms']:.3f} | {t['p95_ms']:.3f} |")
passed = all(val[k]['single']['all']['ci95'][0] > 0 for k, _ in opponents)
note = '两种基准的单局净分区间下限均大于零，通过预设的单局得分门槛。' if passed else '未通过全部单局得分门槛。'
body = f"""# 宜黄麻将 V2 强化学习实测

{note} 最终冻结的是训练 {winner:,} 局时的策略。对局中一席使用 V2，另外三席使用相同的基准。指标均从 V2 的视角统计。线上和默认电脑未替换。

## 独立验收

| 对手 | 方式 | 局数 | 每局净分 | 近似 95% 置信区间 | 胡牌率 | 放铳率 | 流局率 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
{chr(10).join(results)}

每类对手的单局测试用 2,500 组新牌山，各轮换四席。连局测试另取 128 组序列，每组分别从四个位置连续打 8 局，按引擎的结算规则轮庄。区间按整组牌山或序列计算，组内牌局相关。胡牌率包含多响中的胡家，放铳率按局计算。三家同类对手在零和桌上的对称基准为每局 0 分。结果仅适用于当前规则与所测的电脑策略，未测真人对局。

## 单局得分拆分

| 对手 | 坐庄净分/局 | 闲家净分/局 | 胡牌结算/局 | 杠净分/局 | 前烧/局 | 自摸局数 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
{chr(10).join(details)}

胡牌结算含自摸、荣和、放铳和被自摸等全部终局支付。与杠分、前烧相加得到总净分。庄闲两列按实际坐庄与闲家局数分别取平均。

| 单局测试对手 | 决策数 | 平均耗时（毫秒） | 第 95 百分位（毫秒） |
| --- | ---: | ---: | ---: |
{chr(10).join(timings)}

耗时包括合法动作和特征计算、网络评分与选牌，使用本机 Node.js 多进程测量。未包含浏览器绘制与网络传输。

## 训练及选版

本机 {dev['run']['device']}，PyTorch {dev['run']['torch']}，CUDA {dev['run']['cuda']}。模拟器由 CPU 运行，策略和价值网络的优化由 GPU 执行。共 {tr['rounds']:,} 局，其中纯自我对弈 {tr['self']:,} 局，对规则电脑 {tr['rules']:,} 局，对 V1 再打 {tr['v1']:,} 局。共收集 {tr['samples']:,} 次可选决策，分 {dev['updates']} 批更新，PyTorch 峰值显存分配 {dev['peak_mb']} MiB。模拟器和 CUDA 端采样动作对数概率的最大绝对偏差为 {dev['max_drift']:.2g}。

V2 在冻结的 V1 打分基础上学习动作修正，另有价值网络。策略使用公开副露、弃牌顺序统计和未见张数，固定有胡必胡。每局奖励为决策后剩余的真实净得分。已执行 10,000 局随机规则检查。训练和验收均核对实体牌、分差与零和。

| 累计训练局数 | 对原规则电脑净分/局 | 对 V1 净分/局 |
| ---: | ---: | ---: |
{chr(10).join(growth)}

开发集固定为 {dev['walls']} 组牌山。比较两个对手中较低的净分，选择该值最高的检查点。训练、开发、单局验收和连局验收使用不同牌山。开发集只用于选版。

[训练与复现](../training/rl/README.md) · [推理权重](../training/rl/v2.json) · [开发集记录](ppo-dev.json) · [验收与分组净分](ppo-validation.json)
"""
(DOCS/'V2强化学习实测.md').write_text(body,encoding='utf8')
print(body)
