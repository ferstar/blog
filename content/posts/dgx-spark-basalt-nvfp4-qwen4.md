---
title: "DGX Spark 推理引擎换血：从 Strata 切到 Basalt NVFP4 跑 Qwen4-35B-A3B"
slug: "dgx-spark-basalt-nvfp4-qwen4"
date: "2026-12-06T18:40:00+08:00"
tags: ["dgx-spark", "gb10", "basalt", "nvfp4", "qwen4", "dflash2"]
description: "在 DGX Spark（GB10）上用 Strata 跑 Qwen4-35B-A3B UD-Q4_K_M 速度徘徊在 75–90 tok/s。通过源码编译 Maxrio9/Qwen4-Basalt-NVFP4 并切到 NVFP4 + DFlash2，512-token 代码压测达 168.19 tok/s，现网 256K 上下文中文 107.29 tok/s、代码 228.63 tok/s。"
---

Qwen4-35B-A3B 出来后，我先在 DGX Spark（GB10）上用 Strata 跑了 `UD-Q4_K_M`，单路速度落在 75 到 90 tok/s 之间。GB10 是 Blackwell 架构，原生支持 NVFP4，一直用传统量化跑着总觉得亏了硬件底子。

看到开源项目 `Maxrio9/Qwen4-Basalt-NVFP4` 后，我直接在 Spark 上拉源码编译，用逐文件校验的 RadixArk NVFP4 本地转换包跑了一轮 39 组串行压测，测完顺手把现网从 Strata 切到了 Basalt。

## 39 组串行实测

压测阶段独占 GB10，对比了 Basalt 的三种模式（无推测、原生 MTP、DFlash2）和同机 Strata `UD-Q4_K_M` 的表现，并抽查了输出质量。权重采用本地转换的 RadixArk NVFP4 包（官方预打包的部分权重分段和本地转换包有差异）：

| 模式 | Decode 速度 | 显存峰值 | 对比 Strata (`UD-Q4_K_M`) |
| :--- | :---: | :---: | :--- |
| Basalt + DFlash2（512 tok 代码） | 168.19 tok/s | 21,022 MiB | 比同题 Strata（89.61 tok/s）快 87.7% |
| Basalt + DFlash2（~8K 上下文） | 103.06 tok/s | 21,022 MiB | 三组测试均超过 100 tok/s |
| Basalt + 原生 MTP | 122.09 tok/s（峰值） | 20,730 MiB | 比 Strata 省约 4.5 GiB 显存 |
| Basalt（无推测基线） | ~72 tok/s | 19,981 MiB | - |

哪怕不开任何推测解码，Basalt 跑 NVFP4 的裸速就摸到了之前 Strata 挂量化的区间；开上原生 MTP 直接冲上 120 tok/s 以上，显存还比 Strata 省出一大截；换成 DFlash2 后，短代码直接逼近 170 tok/s，拉到 8K 上下文也没有掉出三位数。

## 平滑切流到 `basalt.service`

数据站得住脚，就直接往现网切了。在 Spark 上停用 `strata.service`（保留原 unit 和旧权重，随时可以回滚），上线 systemd 托管的 `basalt.service`，监听 `0.0.0.0:8080`，上下文拉到 262,144（256K），配 DFlash2（`spec=8`），模型别名设为 `Qwen4-35B-A3B`。

整个切换过程从停旧服务到新模型就绪大约 43 秒，开机自启正常，零重启。256K 上下文下，统一内存的 NVML GPU 进程用量稳在 26,262 到 26,346 MiB。现网实测中文复盘跑出 107.29 tok/s，代码样本冲到 228.63 tok/s。

从 Strata 折腾到 Basalt，GB10 的 Blackwell 底子总算没白瞎。

## 相关链接

- 推理引擎：[Maxrio9/Qwen4-Basalt-NVFP4](https://github.com/Maxrio9/Qwen4-Basalt-NVFP4)
- Drafter 权重：[RadixArk/Qwen4-35B-A3B-Dflash2](https://huggingface.co/RadixArk/Qwen4-35B-A3B-Dflash2)
