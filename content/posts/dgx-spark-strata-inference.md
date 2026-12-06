---
title: "在 DGX Spark 上折腾 Strata 推理引擎：从 MTP、DFlash2 到 Inkling 实测"
slug: "dgx-spark-strata-inference"
date: "2026-12-06T18:25:00+08:00"
tags: ["dgx-spark", "gb10", "strata", "llm", "benchmark"]
description: "在 DGX Spark（GB10）上折腾 Strata 推理引擎，先后实测了 MTP 与 DFlash2 切换、0.1.57 到 0.1.67 升级回滚，以及 Qwen 3.8 Flash Next 对比 Inkling 2 Mini 的测速与 5 道同题任务，最终基于实测数据切回 Qwen。"
---

DGX Spark（GB10，aarch64）揣着 128 GB 统一内存，跑本地推理看着宽裕，但真在上面折腾 Strata 引擎，纸面参数和实测手感经常对不上号。

这阵子围绕这台 Spark 上的推理引擎折腾了好几轮：试过把 MTP 换成 DFlash2、升过引擎版本，还被官方 74.3 tok/s 的数字吸引，拉下 Inkling 2 Mini 和手头的 Qwen 3.8 Flash Next 正面跑了一轮同题实测。

## MTP 换 DFlash2 的第一次回退

11 月初 Spark 上跑的是 Strata 0.1.57，主模型 `Qwen 3.8 Flash Next`（`IQ3_S`，256K 上下文），配外置 MTP（`--spec 4 --spec-min-p 0.5`）。引擎升级时只替换了二进制，启动器和配置沿用旧版，新版支持的 `--draft dflash2` 并没有自动打开。

手动切到 DFlash2 跑了一组 3 条短中文请求的对照测试，两边都能正常结束，但端到端速度中位数从 MTP 的 43.3 tok/s 跌到了 DFlash2 的 34.0 tok/s，慢了约 21.6%。虽然小样本代表不了所有负载，但短请求直接掉速两成没法往现网切，测完立刻退回了 MTP。

## 升级 Strata 0.1.67 与 thinking token 的小坑

到 11 月底，把 Spark 的 Strata 从 0.1.57 升到 0.1.67（Control 升到 0.1.68）。首轮切换触发了回滚，复切一次后服务稳住，真实推理和结构化工具调用都跑通了，此时 Qwen 3.8 Flash Next 配 DFlash2 在 Spark 上已经能稳定跑在 50 tok/s 以上。

顺手还踩了一个接口细节的坑：短回复场景下设了 240 token 上限，Strata/Qwen 链路会把 thinking token 和可见回复一起计入 `max_tokens`。额度耗尽触发 `finish_reason=length`，最后只吐出 20 个字符的半句话。

## 拉下 Inkling 2 Mini 实测

Strata 官方公布过 Inkling 2 Mini 在 GB10 上能跑到 74.3 tok/s，看着比手头这台 Spark 上跑出来的 Qwen 快一截。于是直接把 Inkling 2 Mini（`SQ-20`，配 `DSpark`）拉下来测了一轮，文本加视觉权重 19.98 GB，算上 tokenizer 和 GB10 引擎约 20.55 GB。

### 纯文本测速

两边都开 256K 上下文，用同一套测速脚本和英文 prompt，关掉缓存和思考，温度设 0，各生成 256 token。短、长两种输入各跑 2 轮（Qwen 复用当天较早的 DFlash2 实测，Inkling 用 DSpark，未交替运行）：

| 输入规格 | 模型（drafter） | 输入 token | 首字均值 | 完整耗时 | API 解码 |
| :--- | :--- | :---: | :---: | :---: | :---: |
| 短输入（55 行） | Qwen（DFlash2） | 1,496–1,497 | 1.18 s | 5.95 s | 53.5 tok/s |
| 短输入（55 行） | Inkling（DSpark） | 1,329–1,330 | 0.69 s | 6.66 s | 42.8 tok/s |
| 长输入（840 行） | Qwen（DFlash2） | 21,908–21,909 | 9.76 s | 14.85 s | 50.1 tok/s |
| 长输入（840 行） | Inkling（DSpark） | 19,381–19,382 | 12.69 s | 20.77 s | 31.6 tok/s |

短输入下 Inkling 首字确实更快，但完整耗时和解码速度都落后于 Qwen。拉到 20K 左右的长输入后差距更明显，两种输入的两轮完整耗时区间完全没有重叠。

### 五道同题业务实测

纯测速之外，当天还跑了 5 道同题任务：3 道 Agent 实操任务和 2 道 900×500 截图视觉题，计时含全请求。为了不中断 Inkling 正式服务（256K + DSpark），这一阶段 Qwen 用的是 32K + DFlash2 旁路实例：

| 任务 | Qwen | Inkling | 结果对比 |
| :--- | :---: | :---: | :--- |
| 事故简报（180 字内） | 74.88 s | 15.07 s | 核心要点均覆盖，Qwen 额外写明 18 分钟自发现起算 |
| 对账 CSV | 31.45 s | 32.08 s | 下载核验与三处异常均正确 |
| 灰度决策 | 46.85 s | 10.84 s | Qwen 给出明确放量判断；Inkling 遇 Shell 权限拒绝后停下请求授权 |
| 监控截图（视觉） | 1.85 s | 16.28 s | 均答对四项指标与差值 |
| 订单截图（视觉） | 3.39 s | 18.51 s | 均找对最早受阻订单与时差 |

纯文本和视觉延迟放在一起看，Inkling 只有在事故简报这一题上耗时更短；到了两道视觉题，Qwen 的端到端耗时只有 Inkling 的零头，灰度任务里 Qwen 也能直接给出带数据依据的结论。当然，这组对比受限于资源条件、量化格式、drafter 和样本量，只用来决定这台机器上的部署取舍，不代表模型本体的通用能力。

测完当天，我就把 Spark 切回了 Qwen 3.8 Flash Next，保留 256K 上下文和视觉能力。在自己机器上跑真实负载，永远比看官方基准数字管用。
