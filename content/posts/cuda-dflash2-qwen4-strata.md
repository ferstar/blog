---
title: "在 4090 D 上给 Qwen4 补齐 Strata CUDA DFlash2 支持"
slug: "cuda-dflash2-qwen4-strata"
date: "2026-12-06T01:20:00+08:00"
tags: ["cuda", "llm", "strata", "qwen4", "dflash2"]
description: "单卡 RTX 4090 D 跑 Qwen4-35B-A3B 时，MTP 推测解码占掉近 2 GB 显存且吞吐受限。通过 PR #7927 和 #7929 为 Strata 补齐 CUDA DFlash2 与 Prefill block-input tap，并修复 slot 复用串味与流竞态，代码场景达 435.67 tok/s，释放 1.24 GiB 显存并稳跑 3 并发。"
---

Qwen4-35B-A3B 刚出，我就在测试机的单卡 RTX 4090 D（24,564 MiB，Ada SM89）上用 Strata 拉起来了（UD-IQ3_XXS，10,240 个专家全驻显存，主 KV 用 INT8 驻留 32K）。挂着外置 MTP 推测解码（`--spec 4 --spec-min-p 0.5`），单路长输出能跑到 268 tok/s，但 MTP 自己就占了 1,957 MiB，显存被拉到 19,952 MiB，想开多并发根本腾不出手。

紧接着社区放出了 Qwen4-35B-A3B 的 DFlash2 drafter 权重（Q8_0 pack 515 MB）。上游 `Niko1221/Strata` 当时还没合完 Qwen4 的 CUDA DFlash2 支持，我就让 AI 直接改引擎代码，顺手摸了一遍并发上限，最后给上游提了两个 PR（#7927 和 #7929）。

## 上游代码缺了什么

翻了一遍上游仓库，当时只有两个拆开还没合进去的 PR：`#7797` 做了几何维度泛化和 serve 启动校验，但已经和 main 冲突，且缺少 causal attention；`#7810` 单补了 causal block attention。

两者共同漏掉了一个核心环节：CUDA Prefill 阶段的 `block-input` tap 采集。Verifier 已经改为从 `mixed_`（HC mix 和 per-stream norm 之后、attention 之前的向量，层号映射 `id+1`，即 `[19,23,27,31,35] -> [20,24,28,32,36]`）采特征，但 CUDA Prefill 的 `run_impl` 和 `run_layer_major` 仍在采 post-layer residual 均值，而且 CLI 和 serve 也没把 `--draft-tap block-input` 透传给 Prefill。

长 prompt 进来时，Prefill 和 decode/verify 采到的不是同一位置的特征，draft 接受率会直接掉下去。

## 引擎改动与并发修复

### 合并几何泛化与 causal attention

先把 `#7797` 和 `#7810` 整合到同一分支，去掉 `dflash2.cpp` 和 `dflash2.hpp` 里针对 Flash-Next 的硬编码维度（N=2560、32Q/8KV、conv 640），改为按权重 pack 驱动校验，以支持 Qwen4 的几何结构（N=2048、16Q/2KV、conv 512/256、scale stride 64）。同时合入 CUDA scalar 与 sm_80+ BF16 Tensor Core attention（`n_qgroups=NH/4=4`，每两组共享 1 个 KV head），在 8-token 推测块内启用 `key_row <= query_row` 的 causal mask（`STRATA_DF2_ATTN_MODE=causal`）。

### 补齐 CUDA Prefill 的 block-input tap

将 `block_input` 参数一路透传到 Prefill 的 `set_taps`、`reserve_taps` 和 generate.cpp（覆盖单卡与多卡 stage），在 `run_impl` 和 `lm_run` 的 attention-half HC mix 之后采集 `m.mixed`，和 Verifier 的 `mixed_` 及 tap_plan.hpp 保持一致。实测 Prefill 与 Verify 的 tap 最大绝对误差为 `0.00e+00`。

社区 review 时还顺带补了跨后端兼容：同步更新 SYCL prefill.cpp 的 `reserve_taps` 签名，解除非末 stage `on_taps` 回调被误锁在 Loop adapter 下的限制，并补齐 stub 的 `(void) causal`。

### 窗口剪枝与显存控制

DFlash2 直接开 `--spec 8` 时，如果不做置信度剪枝，宽窗口 verify 的开销会把多接受那几个 token 的收益抵消掉。加上 `--draft-conf 0.35` 剪掉低置信 draft 后，verify 代价才压下来。

显存方面，复用目标卡现有的 Q6_K NativeHead（`STRATA_DF2_HEAD=native`）和目标 embedding，不重复拷贝全词表 head；draft ring 固定 2048 滑窗，每个 slot 只占 20.16 MiB，不会随 262K 逻辑上下文线性增长。

### 修复 stream 竞态与 slot 复用串味

排查并发稳定性时发现两处隐患。一是 `Dflash2Drafter::rebuild` 里对 `rb_q_` 和 `rb_d_` 的初始化用了 legacy stream 的 `cudaMemset`，和非阻塞流 `cs_` 存在竞态，改成 `cudaMemsetAsync(..., cs_)` 解决。

二是 `Dflash2Drafter::copy_state_from` 和 `Dflash2Drafter::reset` 漏调了 `clear_deferred()`。slot 复用时，旧会话残留在延迟队列里的行会被重放到新会话里。这部分单拆成了 Bugfix PR `#7929`，补了 `dflash2_clear_deferred_test` 单元测试，并用 `compute-sanitizer memcheck` 跑过 0 errors。

## 同二进制 A/B 实测与第三方消融

对比全部使用同一份 sm_89 Release 二进制，专家全驻显存，每组重复 3 次取中位数。所有场景（EOS、中英文、代码与工具调用、suffix 开关、8K 和 33K 上下文）均通过逐 token greedy parity 校验。

| 场景 | 无推测 | MTP | DFlash2 Q8_0 | 相比 MTP | 剩余显存（DFlash2 vs MTP） |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `zh_long` | 214.82 tok/s | 292.44 tok/s | 319.62 tok/s | +9.3% | 4,887 vs 4,175 MiB |
| `en_long` | 215.14 tok/s | 291.40 tok/s | 336.21 tok/s | +15.4% | 4,929 vs 4,225 MiB |
| `code_tool` | 214.76 tok/s | 313.48 tok/s | 435.67 tok/s | +39.0% | 4,817 vs 4,165 MiB |
| `ctx8k` | 204.51 tok/s | 279.97 tok/s | 308.69 tok/s | +10.3% | 5,519 vs 4,159 MiB |
| `ctx33k` | 197.99 tok/s | 275.16 tok/s | 388.11 tok/s | +41.0% | 5,509 vs 4,159 MiB |

五个场景里，代码与 33K 长上下文的收益最大，相比 MTP 都在四成左右；同时剩余显存比 MTP 多出 650 MiB 到 1.35 GiB。

PR `#7927` 提交后，社区开发者 `zacharyblasczyk` 在 RTX 5090（sm_120，Q4_0 pack + `draft_vocab_en.bin`）上做了第三方复验，同样 bit-exact greedy parity 一致。他在 UD-Q4_K_XL（2,611-tok 长 prompt）上还跑了一组消融：去掉 Prefill `block-input` tap 后吞吐会跌到 468.25 tok/s，反而慢于 MTP 的 482.85 tok/s；加上之后回升到 570.52 tok/s（完整配置跑到 579.04 tok/s）。在代码 prompt 上，UD-IQ4_XS 跑到 649.53 tok/s（+26.3%），UD-IQ2_XXS 跑到 880.33 tok/s（+29.2%）。

## 现网切流与并发压测

现网 `strata.service` 切到 DFlash2 Q8_0（`--spec 6 --draft-conf 0.35`）后，单并发下空闲显存比原 MTP 多出约 1.24 GiB，`/v1/chat/completions` 中文端到端实测在 334.7 到 342.7 tok/s。

接着从 `N=1` 到 `N=12` 压了一轮并发（每个 slot 约占 811 MiB）：

| 并发数 | 聚合吞吐 | 单路吞吐 | TTFT (P50 / P95) | 专家驻留 | 最小空闲显存 |
| :---: | :---: | :---: | :---: | :---: | :---: |
| N=1 | 411.92 tok/s | 411.92 tok/s | 20.5 / 20.5 ms | 100% | 5,478 MiB |
| N=3 | 400.10 tok/s | 157.21 tok/s | 129.2 / 240.3 ms | 100% | 1,251 MiB |
| N=4 | 343.40 tok/s | 94.57 tok/s | - | 96.4% | - |
| N=8 | 402.05 tok/s | 58.42 tok/s | 631.3 / 1,390.2 ms | 71.6% | - |
| N=12 | 328.19 tok/s | - | - | 46.8% | 15 MiB |

对 24 GB 显存来说，3 并发正好卡在零专家换出的位置。到 4 并发时显存开始挤占专家权重，聚合吞吐先跌了一截；继续加到 8 并发虽然聚合能摸到 402 tok/s（wave2 达 428.8 tok/s），但 TTFT 已经拉得很长；12 并发直接顶到显存上限。

最后现网定在 `parallel=3`（带 `clear_deferred` 修复）：idle 占 22,587 MiB，3 路满载 23,531 MiB，剩 1,033 MiB 余量，端到端 11.95 秒吐出 4,608 tokens，聚合 385.67 tok/s，没有串味。

看着 3 路并发稳稳跑在 385 tok/s，两个 PR 也陆续拿到社区的 5090 复验。一个对 CUDA 一窍不通的人，靠 AI 干完这种底层活，放在上古手作年代，想都不敢想。

## 相关链接

- 上游仓库：[Niko1221/Strata](https://github.com/Niko1221/Strata)
- 主 PR（Qwen4 CUDA DFlash2 + causal attention + Prefill block-input tap）：[PR #7927](https://github.com/Niko1221/Strata/pull/7927)
- 社区 RTX 5090 第三方复验与消融：[PR #7927 Comment](https://github.com/Niko1221/Strata/pull/7927#issuecomment-7438695638)
- slot 复用串味修复 PR：[PR #7929](https://github.com/Niko1221/Strata/pull/7929)
- Drafter 权重：[RadixArk/Qwen4-35B-A3B-Dflash2](https://huggingface.co/RadixArk/Qwen4-35B-A3B-Dflash2)
