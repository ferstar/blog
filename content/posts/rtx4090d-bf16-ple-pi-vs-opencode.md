---
title: "给 4090 D 换上 BF16 PLE 后，同考场实测了 pi 和 OpenCode"
slug: "rtx4090d-bf16-ple-pi-vs-opencode"
date: "2026-12-14T08:50:00+08:00"
tags: ["rtx4090d", "qwen4", "swift", "bf16", "pi", "opencode", "strata", "bubblewrap"]
description: "在单卡 24GB RTX 4090 D 上将 Qwen4-35B-A3B 的 PLE 权重从 Q8_0 换为 40.96 GB BF16（零显存增量，单路 468.16 tok/s，三路 531.76 tok/s），并在 37 文件冻结 Bubblewrap 考场上实测 pi 1.10.0 与 OpenCode 1.19.6。"
---

把线上 24GB RTX 4090 D 切到 `Swift Qwen4-35B-A3B` 之后，顺手做了两件收尾测试：一是把系统内存里的 PLE 权重从 Q8_0（21.76 GB）换成官方 BF16（40.96 GB）；二是把本地 coding worker 的客户端从 OpenCode 换成 pi，在同一套 37 文件冻结的 5 题 Bubblewrap 考场上跑了一轮对照。

这篇只记实测数据和边界，不作过度外推。

## 把 PLE 从 Q8_0 换成 BF16

Qwen4-35B-A3B 的 Per-Layer Embedding（PLE）在 Strata 里走 `--ple-io ram`，本身不占显存。只要主机内存够大，把 21.76 GB 的 Q8_0 PLE 换成 40.96 GB 的官方 BF16 PLE 是零显存成本的：

- 内存与启动：RAM 加载耗时 0.4 s，稳态 VmRSS 65.55 GiB，24GB 4090 D 显存占用无新增。
- 吞吐变化：同硬件同引擎（`8e171f0f`）下，单路代码 decode 从 454.29 提到 468.16 tok/s，3 路并发聚合从 527.04 提到 531.76 tok/s。

幅度不大，但主机内存本来空着，换回全精度 PLE 属于顺手可拿的稳健收益。

## 同考场实测 pi 和 OpenCode

换完 BF16 PLE 后，在完全相同的线上服务（Swift + BF16 PLE + DFlash2）、同一套 37 文件冻结考场和相同作答提示词下，跑了三组单轮 5 题盲测：

- pi 默认档：客户端原生传 `medium`，服务端 Qwen4 方言将其映射为 `high`。
- OpenCode 默认档：省略推理档位，服务端同样渲染为 `high`。
- OpenCode `xhigh` 档：显式传 `reasoning_effort=xhigh`。

{{< mermaid >}}
flowchart LR
    BW["Bubblewrap Sandbox (37 Frozen Files)"] --> C1["pi 1.10.0 Default (mapped to high)"]
    BW --> C2["OpenCode 1.19.6 Default (rendered high)"]
    BW --> C3["OpenCode 1.19.6 xhigh"]
    C1 --> SRV["Strata 8e171f0f (Swift + BF16 PLE + DFlash2)"]
    C2 --> SRV
    C3 --> SRV
{{< /mermaid >}}

三组核心对照如下：

| 指标 | `pi 1.10.0` 默认 | `OpenCode 1.19.6` 默认 | `OpenCode 1.19.6` `xhigh` |
| :--- | :---: | :---: | :---: |
| 公开 / 隐藏通过 | 10/10 · 34/35 | 10/10 · 33/35 | 10/10 · 34/35 |
| 考后补充探针 | 1/3 | 1/3 | 1/3 |
| Task 2 `tsc --noEmit` | 通过 | 通过 | 通过 |
| Task 4 8 MiB 探针峰值 | 8.39 MB | 2,232 B | 16.78 MB |
| 五题累计耗时 | 163.25 s | 216.66 s | 318.27 s |
| 推理 token 总量 | 34,221 | 60,771 | 90,877 |
| 非推理输出 token | 22,847 | 21,071 | 22,605 |
| HTTP 200 / 工具调用 / 工具错误 | 60/60 · 70 · 0 | 75/75 · 80 · 0 | 65/65 · 78 · 0 |

三组在工具调用稳定性上都过关，没有出现畸形 JSON 或参数错误。主要差别在客户端开销和推理长度：同样落到 `high` 档，`pi` 的系统提示和工具链路更轻，总耗时比 `OpenCode` 默认档少 24.65%、推理 token 少 43.69%；对比 `OpenCode xhigh`，耗时几乎减半（-48.71%），推理 token 少了 62.34%。

## 失分、探针与样本边界

把三组的失分和边界摊开看，能避免得出过头的结论：

- 共同失分：三组都在 Task 5 的非法 UTF-8 用例失分（先整文件解码再枚举行，stderr 报了字节位置 10 但漏报 `line 2`）。`OpenCode` 默认档另外在 Task 1 漏了一项隐藏用例（6/7），`pi` 和 `OpenCode xhigh` 在 Task 1 均为 7/7。
- 补充探针：三组都是 1/3（Task 2 null-prototype 数组通过，Task 1 取消重叠均失败）。Task 4 的 8 MiB 超长行内存峰值波动很大，OpenCode 默认档压到了 KB 级，pi 和 OpenCode xhigh 则落到了 MB 级（见上表）。
- 样本边界：三组都只是单轮、五道小型工程题的一次采样。33/35 与 34/35 的 1 分之差，以及单次运行中 Task 4 内存实现写法带来的波动，都落在正常采样方差内，不能据此断言某个客户端在所有任务上都必然更高分。

---

从工程实用角度看，换 BF16 PLE 不花显存且吞吐略涨，可以直接留在线上；`pi` 在同考场里用更少的请求数和推理 token 跑出了相近的通过率，日常给本地千问派活切到 `pi` 更省时间，也就够用了。
