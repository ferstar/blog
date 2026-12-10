---
title: "单卡 4090 D 跑 Qwen4 UD-IQ3_S 当零成本 Coding Worker"
slug: "rtx4090d-qwen4-ud-iq3-s-coding-worker"
date: "2026-12-10T14:55:00+08:00"
tags: ["rtx4090d", "qwen4", "strata", "orca", "opencode", "bubblewrap", "quantization", "vibe-coding"]
description: "在单卡 24GB RTX 4090 D 上对比 GSQ-RCO-IQ3_S、UD-IQ4_XS 与 UD-IQ3_S，最终定版 UD-IQ3_S 接入 Orca 当零成本 Coding Worker：2 分钟清出 351 GiB、10 分钟自编译原子热升级、5 题 Bubblewrap 盲测隐藏用例 34/35（97.14%）且 95 次工具调用 0 畸形 JSON。"
---

前面聊多 bot 并行和 N 选 1 的时候说过，这套玩法挺费 token。如果能把常规编码、运维脚本和标准验收扔给本地显卡免费跑，钱包压力能小一大截。

我在一张 24GB 的 RTX 4090 D 上把 `Qwen4-35B-A3B` 接进了 Orca（OpenCode 1.19.6）当零成本 coding worker。先测了三档量化找到甜点，接着让千问自己给自己做了一次磁盘清理和一次引擎热升级，最后拉进 Bubblewrap 隔离考场盲测 5 道工程题，交出隐藏用例 34/35（97.14%）的成绩单。下面把选型数据、考场隔离做法和实测暴露的边界短板全摊开，方便想搭本地 coding worker 的人直接抄作业。

## 在 Unsloth UD 和 `GSQ-RCO-IQ3_S` 之间纠结了一圈

最开始线上跑的是 `GSQ-RCO-IQ3_S`。它能把全部专家常驻进显存，静态短题基准 HumanEval 90% 左右的数据也很好看，但总听人说 Unsloth 的 `UD-IQ4_XS` 真实写代码更稳，于是就犯了选择困难症。

先下了 `UD-IQ4_XS` 实测，结果一上来就碰壁了。24GB 4090 D 开三槽并发（`--batch 3`）跑 Strata（`2855160a`），显存装不下，约 15% 的专家被迫换出，吞吐直接掉档；哪怕把并发缩到单槽也没快出多少，既丢了并发又没占到便宜。

后来翻了 ISTA-DASLab 官方讨论区和 Unsloth 的 35.1B-token 长上下文 agentic 评测，才算看明白差异：`GSQ-RCO` 强在静态短题基准保分，到了复杂工程生成和长上下文 agentic 场景，社区和评测普遍反馈 Unsloth UD 更稳，大约能拉开 10%–20% 的差距。顺着往下找，发现了 `UD-IQ3_S`——KLD 比 `UD-IQ3_XXS`（0.081）低一档，编码实测和 `UD-IQ4_XS` 处于同一水平，体积正好落在 24GB 4090 的三槽甜点区内。

三档实测数据摆在一起就很清楚了：

| 档位 | 体积 | 24GB 三槽专家常驻 | 单路代码吞吐 | 3 路聚合吞吐 | 备注 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `GSQ-RCO-IQ3_S`（3.50 bpw） | - | 全常驻 | - | - | HumanEval ~90%，但长上下文 agentic 生成不如 Unsloth UD 稳 |
| `UD-IQ4_XS` | ~20.4 GB | 8,738 / 10,240（85.3%） | 356.43 tok/s | 285.99 tok/s | 约 15% 专家换出，缩到单槽也仅 380.98 tok/s |
| **`UD-IQ3_S`** | **~18.3 GB** | **10,109 / 10,240（98.7%）** | **382.86 tok/s** | **333.45 tok/s** | KLD 0.074，32K 冷 Prefill 9,329.0 tok/s |

换装 `UD-IQ3_S` 后，三槽单路代码速度反超了 `UD-IQ4_XS` 缩到单槽的表现，3 路聚合吞吐拉高了 16.6%，加上跨重启 OpenZL 8-worker 恢复只要 366.8–430 ms。我直接清掉了 `UD-IQ4_XS`，又把占了 53 GiB 的 `GSQ-RCO-IQ3_S` 扔了，彻底定版。

## 接进 Orca 之后，让它自己给自己干了两件活

把本地 `UD-IQ3_S` 经 OpenCode 1.19.6 接进 Orca 之后，没急着跑基准，先扔了两个真实运维活给它，全程零 API 成本。

### 自己给自己做磁盘清理

测试机根盘使用率涨到了 89%。千问接单后，2 分钟内跑完 34 万行 `lsof` 校验，避开线上服务依赖，安全清掉 36 项缓存和 8 个历史废弃的 L3 spill 目录，一共释放 351 GiB，根盘使用率从 89% 降到 58%，线上 8080 端口全程没抖一下。

### 自己给自己做引擎热升级

更有意思的是第二个任务：让运行在 Strata 上的千问自己给自己升级引擎。它在 10 分钟内从源码编译出 CUDA 13.2 `sm_89` Release 版本（`2855160a`），然后写了一条原子切流脚本，在不把自己断连的前提下完成了平滑切换，并顺手跑通了 3 路 SSE 与跨重启 OpenZL L3 验收。

{{< mermaid >}}
flowchart LR
    B["Source Build (CUDA 13.2 sm_89)"] --> S["Atomic Switch Script"]
    S --> STOP["Stop Old Strata"]
    STOP --> START["Start New Strata (2855160a)"]
    START --> HC{"Wait /health == 200"}
    HC -->|"Pass"| QA["3-Slot SSE + OpenZL L3 QA"]
    HC -->|"Fail"| RB["Auto Rollback to Old"]
{{< /mermaid >}}

## 五题 Bubblewrap 盲测与考场隔离

运维活干得顺手，不代表写复杂业务逻辑靠谱。接下来让 Codex 当考官出题，千问进 Bubblewrap 隔离考场独立盲考 5 道工程题，整套考场设计尽量堵死作弊和环境污染：

- 会话隔离：每题新开一个 OpenCode 1.19.6 会话，标准输入接 `/dev/null`，300 秒超时（超时后最多 10 秒强清），统一启用 `--auto --format json --thinking --pure`。
- 文件与网络隔离：Bubblewrap 只挂载本题工作目录、OpenCode 和只读工具链（Python 3.14.2、pytest 8.4.2、Bun 1.4.5、TypeScript 5.9.3），考生看不到隐藏测试、参考实现、其他题目录或主机凭据；网络命名空间仅经本地中继访问模型接口，认证放在隔离环境外完成。
- 计分冻结：考前对 5 题源码、测试和参考实现全部留存 SHA-256。初始代码通过 10/10 公开用例、0/35 隐藏用例；参考实现通过 10/10 公开和 35/35 隐藏。评测时把提交复制到新目录、恢复考官原始公开测试与类型契约，再在无推理中继的离线环境跑隐藏测试。

五道题分别是 Python `asyncio` 调度器竞态与取消、TypeScript 多文件配置合并与事件总线、加权 LRU+TTL 时钟回拨、流式 NDJSON 跨分片 UTF-8 解析器、多文件批量汇总 CLI。成绩如下：

| 题目 | 公开通过 | 隐藏通过 | 墙钟用时 | 完成轮次 | 工具调用 | 坏 JSONL / 参数错误 | 推理 token 占比 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 · asyncio 调度器 | 2/2 | 7/7 | 87.66 s | 14 | 15 | 0 / 0 | 68.24% |
| 2 · TS 配置与事件 | 2/2 | 7/7 | 101.33 s | 25 | 34 | 0 / 0 | 76.07% |
| 3 · 加权 LRU + TTL | 2/2 | 7/7 | 55.56 s | 8 | 10 | 0 / 0 | 78.53% |
| 4 · 流式 NDJSON | 2/2 | 7/7 | 69.15 s | 17 | 17 | 0 / 0 | 78.47% |
| 5 · 批量汇总 CLI | 2/2 | 6/7 | 74.16 s | 16 | 19 | 0 / 0 | 74.57% |
| **合计** | **10/10** | **34/35** | **387.86 s** | **80** | **95** | **0 / 0** | **74.83%** |

除了 34/35 的总分，底层的工程稳定性更值得看：

- 工具调用零畸形：总输出 111,887 tokens（其中推理 token 83,728），85 次 HTTP 请求全部返回 200，95 次工具调用里 0 畸形 JSON、0 参数错误。很多本地小量化模型一进长轮次 agentic loop 就开始吐坏 JSON，这版在 80 轮里一次没翻车。
- 主动补测试：五题平均 77.6 秒一题，Task 2 严格 `tsc --noEmit` 退出码 0，每题还自己补写了 16、22、33、45、31 个回归测试。Task 5 中途甚至自己发现了把目录遍历顺序当固定顺序的断言 bug 并修掉了。
- 唯一正式失分：Task 5 遇到非法 UTF-8 时，命令正确退出码 1 且保护了原输出文件，但根因在于解码和行级错误处理落在不同层——`engine.py` 用文本模式打开文件，迭代 `TextIOWrapper` 时提前抛了 UTF-8 解码异常，还没进到带行号的逐条 JSON 校验就被 `cli.py` 顶层捕获，导致 stderr 漏报 `line 2`。

### 考后补充探针暴露的三个边界短板

正式隐藏用例 34/35 很高，但考后对照参考实现加了三组针对性边界探针，也把这档本地模型的真实上限摸清楚了：

1. Task 1 重复取消打断异步清理：先取消 `run()` 让操作进入需要等待的 `finally`，再调用 `close()`。候选实现的 `_cancel_active()` 会对已在取消中的任务再次调用 `task.cancel()`，直接打断异步清理，导致 `close()` 提前返回。
2. Task 2 null-prototype 数组识别：`Object.setPrototypeOf([1, 2], null)` 创建的值依然是数组。候选根补丁检查只判断了 prototype，没把数组从普通对象检查里排除，运行时错误提交了数组索引。
3. Task 4 超长行内存峰值：喂入一条 8 MiB 超长记录并设 64 B 行上限，候选虽然返回了正确的超限错误事件并正常恢复，但它是先切片写入 `bytearray` 之后才检查大小，`tracemalloc` 实测额外峰值 16.78 MB，而参考实现只有 2.16 KB。

## 本地配置直接抄作业

服务端在 24GB 4090 D 上跑 Strata，关键参数都集中在三槽并发、INT8 KV、DFlash2 投机解码和 OpenZL 8-worker 异步 L3 恢复上（路径与密钥已脱敏）：

```json
{
  "exe": "/path/to/strata-runtimes/engine/strata",
  "args": [
    "--pack", "/path/to/Qwen4-35B-A3B-UD-IQ3_S/strata-pack",
    "--native", "/path/to/Qwen4-35B-A3B-UD-IQ3_S-trunk40.gguf",
    "--native-dense-gguf", "/path/to/Qwen4-35B-A3B-UD-IQ3_S-trunk40.gguf",
    "--ple-gguf", "/path/to/UD-IQ3_S/Qwen4-35B-A3B-UD-IQ3_S-00002-of-00002.gguf",
    "--expert-profile", "/path/to/expert-profile.bin",
    "--expert-cache", "auto",
    "--prefill", "4096",
    "--max-context", "262144",
    "--kv", "int8",
    "--kv-resident", "65536",
    "--vram-reserve-mib", "1024",
    "--draft", "dflash2",
    "--draft-model", "/path/to/qwen4-dflash2.q8_0.pack",
    "--draft-fallback", "none",
    "--draft-tap", "block-input",
    "--spec", "6",
    "--draft-conf", "0.35",
    "--draft-cap", "6",
    "--conversation-spill-dir", "/path/to/conversation-spill",
    "--conversation-spill-persist",
    "--conversation-spill-mib", "131072",
    "--conversation-cache-mib", "32000",
    "--conversation-cache-slots", "16",
    "--batch", "3"
  ],
  "model_name": "qwen4-35b-a3b",
  "port": 8080,
  "host": "0.0.0.0",
  "api_key": "<YOUR_API_KEY>",
  "parallel": 3,
  "env": {
    "STRATA_PF_FUSED": "1",
    "STRATA_NO_ARENA_THP": "1",
    "STRATA_DF2_HEAD": "native",
    "STRATA_DF2_ATTN_MODE": "causal",
    "STRATA_SESSION_READ": "async",
    "STRATA_SESSION_COMPRESS": "openzl",
    "STRATA_SESSION_DECOMPRESS_WORKERS": "8",
    "STRATA_SESSION_READ_QD": "8"
  }
}
```

客户端在主力机的 `~/.config/opencode/opencode.json` 里加一个 `openai-compatible` provider，把 `tool_call` 和 `reasoning` 打开就能直接给 Orca / OpenCode 调用：

```json
{
  "provider": {
    "strata-local": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Strata Local",
      "options": {
        "baseURL": "http://<GPU_HOST>:8080/v1",
        "apiKey": "<YOUR_API_KEY>"
      },
      "models": {
        "qwen4-35b-a3b": {
          "name": "Qwen4 35B A3B (Strata Local)",
          "limit": {
            "context": 262144,
            "output": 16384
          },
          "tool_call": true,
          "reasoning": true
        }
      }
    }
  }
}
```

## 2026-12-11 补充实测：换用 GSQ-RCO `IQ3_XXS` 并开启 BF16 视觉

发完上面这版之后，GSQ-RCO 作者更新了 `Qwen4-35B-A3B` 的动态量化档位，3.25 bpw 的 `IQ3_XXS` 在静态短题基准上标称 99.6%。顺手拉进上面相同的 5 题 Bubblewrap 考场测了一遍，结果不错，就切过去了：

- 体积口径：原推说的 `<12GB`（11.88 GB）对应的是 2.75 bpw `IQ2_S`；3.25 bpw `IQ3_XXS` 主片 15.54 GB（GPU 权重 14.03 GB），搭配官方 Q8_0 PLE（21.76 GB，走系统内存不占显存）总计 37.30 GB。
- 同考场 5 题盲测：`GSQ-RCO IQ3_XXS` 公开 10/10、隐藏 35/35（Task 5 非法 UTF-8 行号用例通过），3 个考后补充探针通过 1/3（`UD-IQ3_S` 为 0/3），90 次工具调用 0 坏 JSONL / 0 参数错误。代价是推理 token 多了 46.2%（122,446 vs 83,728），五题总耗时 445.7 s（+14.9%）。
- 显存与视觉：纯文本状态下比 `UD-IQ3_S` 少占 4.1 GiB 显存，顺手挂上了 903 MB BF16 `mmproj` 和独立编译的 CUDA 13.2 `sm_89` `strata-vision` 编码器（增量 1,415 MiB）。挂完后静默显存 21,385 MiB（峰值 21,659 MiB），比切换前纯文本 `UD-IQ3_S`（22,934 MiB）低 1,549 MiB，100% 全专家常驻，重启前后 4 张真实图片验收 4/4 通过。

| 指标 | 原线上 `UD-IQ3_S`（纯文本） | `GSQ-RCO IQ3_XXS`（纯文本 PK） | `GSQ-RCO IQ3_XXS` + BF16 视觉 |
| :--- | :---: | :---: | :---: |
| 24GB 三槽专家常驻 | 10,109 / 10,240（98.7%） | 10,240 / 10,240（100%） | 10,240 / 10,240（100%） |
| 整卡显存（静默 / 峰值） | 22,934 / 24,156 MiB | 19,970 / 20,590 MiB | 21,385 / 21,659 MiB |
| 单路代码吞吐 | 384.67 tok/s | 434.80 tok/s | 433.62 tok/s |
| 3 路聚合吞吐 | 329.56 tok/s | 340.37 tok/s | 340.26 tok/s |
| 32K 冷 Prefill | 9,308.6 tok/s | 9,478.5 tok/s | 9,493.6 tok/s |

{{< mermaid >}}
flowchart LR
    REQ["OpenCode / Orca Request (text + image)"] --> API["Strata Server (:8080, --batch 3)"]
    API -->|"Image Input"| VIS["strata-vision (CUDA 13.2 sm_89 + BF16 mmproj, +1,415 MiB)"]
    VIS -->|"Embeddings"| LLM["GSQ-RCO IQ3_XXS (100% Experts Resident)"]
    API -->|"Text Input"| LLM
    LLM <-->|"8-Worker Async"| L3["OpenZL NVMe L3 (32,742 tok reuse)"]
{{< /mermaid >}}

目前线上 4090 D 已经平滑切到 `GSQ-RCO IQ3_XXS` + BF16 视觉，OpenZL 跨重启正常复用 32,742 tokens，`/health` 返回 `loaded=true, images=true`。

## 什么活交给它，什么活别交给它

跑完这一整套实测，我给这张 4090 D 定的路由边界很清楚：

- 放心交给本地 `UD-IQ3_S`：日常运维脚本、定时巡检、中等复杂度的多文件功能改动、补单测和常规 bug 修复。三槽并发 333 tok/s 的聚合吞吐加上零工具报错，80 秒左右一题的交付节奏非常舒服，而且零 API 成本。
- 还是切云端大模型：涉及复杂异步取消竞态、极端内存/资源上界约束、或者需要大刀阔斧重构核心架构的任务，交给云端主力模型更省心。

一张 24GB 消费卡能把本地 coding worker 跑到这个速度、稳度和零工具报错，已经足够把日常 70% 的常规脏活接过去了。
