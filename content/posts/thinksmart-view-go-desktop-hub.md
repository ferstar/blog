---
title: "用 Go 把百元 ThinkSmart View 改成桌面智能中枢"
slug: "thinksmart-view-go-desktop-hub"
date: "2026-12-10T15:08:00+08:00"
tags: ["thinksmart-view", "golang", "weston", "mygo", "airplay", "uxplay", "embedded", "linux"]
description: "放弃 Phosh 与全屏浏览器，在 Weston 上用原生 Go + MyGo v1.0 把 2GB RAM 的 Lenovo ThinkSmart View 改成集本地语音唤醒、自适应电子相册、蓝牙 Hi-Fi 音箱、AirPlay 硬件音量同步与全套硬件传感器于一体的桌面智能中枢。"
---

百元收来的 Lenovo ThinkSmart View，硬件底子摆在那儿：MSM8953、Adreno 506、ARM64，内存只有 2GB，屏幕是原生 800x1280 竖屏旋转成 1280x800 横屏用。在这种配置上跑 Phosh 桌面再套全屏浏览器，光开机和渲染就能把内存和 CPU 吃干抹净。

干脆把笨重的桌面环境全砍了，直接在 Weston（DRM + pixman）上用原生 Go + MyGo v1.0 写了一套前台应用 `thinksmart-hub`。语音助手、自适应电子相册、蓝牙音箱、AirPlay/DLNA 投屏和机身全套传感器全部塞进 2GB 内存里跑，顺手把所有魔改和踩坑都整理开源了。

![ThinkSmart Hub 实机首页](/images/thinksmart-hub-home.webp)

## 整体架构与代码仓库

整套系统的核心思路是硬件与音视频留在本地，对话能力通过 stdio JSON-RPC 外接：

- 主程序：[thinksmart-hub](https://github.com/ferstar/thinksmart-hub)（Go 工程化布局 `cmd/thinksmart-hub` + `internal/sensors`）
- AirPlay 魔改：[UxPlay (`feat/pulse-volume-sync`)](https://github.com/ferstar/UxPlay/tree/feat/pulse-volume-sync)
- 音乐播放定制：[mygo-music (`feat/voice-control`)](https://github.com/ferstar/mygo-music/tree/feat/voice-control)（基于 v0.1.26，增加语音控制 Unix socket、seek/播放模式、语音暂停保留用户播放意图、限制在线搜歌超时）
- 对话 Agent 后端：[dimcode](https://github.com/arcships/dimcode)（通过 `dimcode acp` stdio JSON-RPC 接入，唤醒、ASR、TTS 和硬件控制全部留在 Hub 本地）

{{< mermaid >}}
flowchart LR
    HW["Sensors (VCNL4200 / bma253 / thermal_zone)"] --> HUB["thinksmart-hub (Go + MyGo on Weston)"]
    MIC["Mic -> sherpa-onnx (Wakeword + ASR)"] --> HUB
    HUB <-->|"stdio JSON-RPC"| DIM["dimcode acp"]
    HUB <-->|"Unix Socket"| MUS["mygo-music"]
    AP["AirPlay (UxPlay) / BT A2DP / DLNA"] -->|"Bypass AEC -> ALSA"| SPK["Hardware Speaker"]
    HUB -->|"Idle 20s -> Switch Back AEC"| SPK
{{< /mermaid >}}

## 语音与音频双路切换，以及 AirPlay 音量同步

桌面智能中枢最容易翻车的地方在音频：语音交互需要回声消除（AEC），但放音乐时走 AEC 会把音质毁掉。

现在的做法是双路自动切换：

- 本地语音链路用 `sherpa-onnx` 跑唤醒词（“小智小智”，带平翘舌和连读容错）加流式 ASR，支持连续会话打断。
- 蓝牙 A2DP Sink（SBC-XQ / LDAC / aptX，配合 WirePlumber AVRCP 绝对音量同步）或 AirPlay 一旦开始播放，音频链路直接绕过 AEC 直通 ALSA 硬件扬声器；停播空闲 20 秒后自动切回 AEC 语音模式。

投屏和 AirPlay 这块踩了三个具体的坑：

1. Ubuntu 旧源里的投屏包有 `waylandsink` 断言问题，最后在 ARM64 环境（Ubuntu 24.04）下从源码自编译了新版 UxPlay v1.73.7 和 GMediaRender v0.3.1 替换掉。
2. AirPlay 刚起播时容易出现 underflow 卡音，把 `pulsesink` 缓冲拉大到 500ms 后彻底消掉。
3. 原版 UxPlay 的软件音量衰减和系统音量叠加会导致双重衰减。我在 v1.73.7 上用原生 `libpulse` 加 100ms 合并防抖，实现了 iPhone / macOS AirPlay 单向同步硬件扬声器音量与静音，同时让 GStreamer 内部保持 unity 满增益。

## 修掉假黑屏，用 Go 收编全套硬件传感器

旧方案的熄屏其实是个“假黑屏”——背光只是降到了 `brightness=10`、`bl_power=0`，晚上放在床头还是泛白发亮。查清之后改成真正的硬件断电（`brightness=0`、`actual_brightness=0`、`bl_power=4`），同时拦住自动亮度在熄屏状态下抢亮。

机身自带的一堆传感器也全部用 Go 收编进 `internal/sensors`，不再挂一堆散装 Python 脚本：

- VCNL4200 接近与环境光传感器：Go 直接读 SMBus 替代旧 Python 守护进程，实现可配置阈值的挥手亮屏，环境光极暗时自动切入低亮纯黑的暗夜时钟模式。
- `bma253` 三轴加速度计：实现不重启 Weston 的横竖屏自动旋转，MyGo 布局和触控坐标同步映射（现场还顺手修过一次竖屏 180 度倒置），外加双击机身敲击交互。
- `thermal_zone`：直接读取 CPU、GPU 和 PMIC 实时温度用于状态监控。

## 在 2GB 内存上用 `perf` 抠 CPU

功能全塞进去之后，2GB 内存加老旧 MSM8953 的 CPU 占用一度不好看：干净启动下不管亮屏还是熄屏，CPU 都常年挂在 50% 以上。

升级 `mygo v1.0.0-beta.4` 之后，直接上 `perf` 抓火焰图，热点非常集中——图像采样混合、重复缩放，再加上多余的传感器轮询。对症改了三处：显式指定 Cairo 渲染、给相册加上有界缓存、精简冗余传感器轮询。改完之后，同样干净启动：

| 状态 | 优化前 CPU | 优化后 CPU | 降幅 |
| :--- | :---: | :---: | :---: |
| 熄屏 | 50.25% | 30.27% | -19.98 pct |
| 亮屏 | 51.79% | 39.16% | -12.63 pct |

---

折腾完这套东西，一台百元级旧硬件在 Weston 和原生 Go 手里总算有了桌面智能中枢的样子，2GB 内存也能跑得清清爽爽。
