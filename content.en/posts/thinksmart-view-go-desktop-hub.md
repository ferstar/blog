---
title: "Turning a Cheap Lenovo ThinkSmart View Into a Native Go Desktop Hub"
slug: "thinksmart-view-go-desktop-hub"
date: "2026-12-10T15:08:00+08:00"
tags: ["thinksmart-view", "golang", "weston", "mygo", "airplay", "uxplay", "embedded", "linux"]
description: "Ditching Phosh and fullscreen browsers to run a native Go + MyGo v1.0 app directly on Weston (DRM + pixman) on a 2GB RAM Lenovo ThinkSmart View: local wakeword + ASR, adaptive photo frame, Hi-Fi Bluetooth/AirPlay audio with hardware volume sync, and full Go sensor integration."
---

A cheap secondhand Lenovo ThinkSmart View gives you an MSM8953, Adreno 506, ARM64, just 2GB of RAM, and a native 800x1280 panel rotated to 1280x800 landscape. Running Phosh plus a fullscreen browser on that hardware burns through memory and CPU before the app even does anything useful.

So I stripped out the heavy desktop stack and wrote `thinksmart-hub`—a native Go + MyGo v1.0 foreground app running directly on Weston (DRM + pixman). Voice assistant, adaptive photo frame, Bluetooth Hi-Fi speaker, AirPlay/DLNA casting, and every onboard hardware sensor now fit cleanly inside 2GB of RAM. All modifications and fixes are open-sourced.

![ThinkSmart Hub Home Screen](/images/thinksmart-hub-home.webp)

## Architecture and Open-Source Repositories

The design keeps hardware, audio, and local speech processing inside the hub while delegating conversational agent logic over stdio JSON-RPC:

- Main hub: [thinksmart-hub](https://github.com/ferstar/thinksmart-hub) (`cmd/thinksmart-hub` + `internal/sensors`)
- AirPlay fork: [UxPlay (`feat/pulse-volume-sync`)](https://github.com/ferstar/UxPlay/tree/feat/pulse-volume-sync)
- Music player fork: [mygo-music (`feat/voice-control`)](https://github.com/ferstar/mygo-music/tree/feat/voice-control) (based on v0.1.26, adding a Unix socket for voice control, seek/playback modes, preserving user play intent across voice pauses, and bounding online search timeouts)
- Agent backend: [dimcode](https://github.com/arcships/dimcode) (connected via `dimcode acp` stdio JSON-RPC; wakeword, ASR, TTS, and hardware control stay in the hub)

{{< mermaid >}}
flowchart LR
    HW["Sensors (VCNL4200 / bma253 / thermal_zone)"] --> HUB["thinksmart-hub (Go + MyGo on Weston)"]
    MIC["Mic -> sherpa-onnx (Wakeword + ASR)"] --> HUB
    HUB <-->|"stdio JSON-RPC"| DIM["dimcode acp"]
    HUB <-->|"Unix Socket"| MUS["mygo-music"]
    AP["AirPlay (UxPlay) / BT A2DP / DLNA"] -->|"Bypass AEC -> ALSA"| SPK["Hardware Speaker"]
    HUB -->|"Idle 20s -> Switch Back AEC"| SPK
{{< /mermaid >}}

## Dual-Path Audio Switching and AirPlay Volume Sync

Audio is where desktop hubs usually fall apart: voice interaction needs acoustic echo cancellation (AEC), while music playback through AEC ruins sound quality.

The hub handles this with automatic dual-path switching:

- Local voice uses `sherpa-onnx` for wakeword detection (with phonetic/slurred-speech tolerance) plus streaming ASR and barge-in during continuous conversations.
- Whenever Bluetooth A2DP Sink (SBC-XQ / LDAC / aptX with WirePlumber AVRCP absolute volume sync) or AirPlay starts playing, audio bypasses AEC straight to the ALSA hardware speaker. After 20 seconds of idle playback, it switches back to AEC voice mode automatically.

Three specific casting and AirPlay issues had to be fixed along the way:

1. Ubuntu's older repository packages hit `waylandsink` assertions, so I built fresh ARM64 binaries of UxPlay v1.73.7 and GMediaRender v0.3.1 from source on Ubuntu 24.04.
2. AirPlay suffered startup underflow stutters until I increased the `pulsesink` buffer to 500ms.
3. Stock UxPlay's software volume attenuation stacked with system volume, causing double attenuation. On top of v1.73.7, I used native `libpulse` with 100ms coalesced debouncing to sync iPhone/macOS AirPlay volume and mute one-way to the hardware speaker while keeping GStreamer at unity gain.

## Fixing Fake Screen-Off and Moving Every Sensor to Go

The previous screen-off path was actually a fake blackout—it only dimmed the backlight to `brightness=10` with `bl_power=0`, leaving the panel glowing dimly at night. I switched it to true hardware power-off (`brightness=0`, `actual_brightness=0`, `bl_power=4`) and blocked auto-brightness from waking the backlight while off.

Every onboard sensor was also consolidated into `internal/sensors` in Go, retiring the old Python daemons:

- VCNL4200 proximity + ambient light sensor: direct Go SMBus reads for configurable wave-to-wake, plus automatic switch to a low-brightness pure-black night clock mode in near-darkness.
- `bma253` 3-axis accelerometer: automatic portrait/landscape rotation without restarting Weston (synchronizing MyGo layout and touch coordinate mapping, including a fix for 180-degree inverted portrait), plus double-tap chassis interaction.
- `thermal_zone`: live CPU, GPU, and PMIC temperature monitoring.

## Profiling CPU Usage on 2GB RAM With `perf`

Once all features were wired in, CPU usage on the aging MSM8953 sat above 50% on a clean boot regardless of whether the screen was on or off.

After upgrading to `mygo v1.0.0-beta.4`, `perf` flamegraphs pinpointed the exact hotspots: image sampling/blending, repeated rescaling, and redundant sensor polling. Explicitly selecting Cairo rendering, adding a bounded photo cache, and trimming sensor polling dropped clean-boot CPU across the board:

| State | Before | After | Delta |
| :--- | :---: | :---: | :---: |
| Screen Off | 50.25% | 30.27% | -19.98 pct |
| Screen On | 51.79% | 39.16% | -12.63 pct |

---

With Weston and native Go doing the heavy lifting, a cheap piece of old hardware finally feels like a real desktop hub—running cleanly inside 2GB of RAM.
