---
title: "Goodbye Sessions, Hello Bots"
slug: "goodbye-sessions-hello-bots"
date: "2026-12-09T11:10:00+08:00"
tags: ["vibe-coding", "ade", "orca", "btrfs", "cow", "tailscale", "sing-box", "ai-agent"]
description: "写给重度多 Agent 用户的 10 条 vibe coding / ADE 进阶实战经验：单一主 Bot 编排、CoW 零拷贝工作区、N 选 1 并行探索、循环上限、隔离端到端验收、磁盘巡检治理与 sing-box + Tailscale 远程调度。"
---

开七八个终端 session 同时跑 coding agent，听起来很高效，实际用下来多半是在给自己找活干。我觉得人脑是不适合做多线程的，至少我的不是——我自己多线程切 session 作战撑死 4 并发，再多的话，一天干下来大脑负担很重，最后人成了 agent 之间的人肉路由器。

这篇文章不聊工具怎么装、怎么配入门，默认你已经在用多 agent 写代码了。虽然我日常用的是 Orca，但下面这些其实算是 vibe coding 的通用经验，换任何 ADE 都可以套用。坐好扶稳，可能有点费 token。

## One Bot to Rule Them All

忘掉 sessions，只跟一个主 bot 对话。

主 bot 建议挂 Gemini 4 Neon 这类响应快、擅长长上下文协调的模型，但有一条铁律：不要让主 bot 自己下场写代码。它的职责就是收需求、拆任务、派活给下面的 workers 和专职 bots，最后收口汇报。

我把不同模型的特点直接写进主 bot 的派活规范里，让它按任务复杂度自主分配：

- 复杂架构设计、深度疑难排查、高难度编码和复杂 UI 打磨，派给 GPT-6.2 Astra。
- 常规编码、标准验收、脚本执行，派给 GPT-6.2 Sol。

主 bot 保持干净的全局视角，重活累活全在 worker 里消化。需要代码审查、定时巡检、UI 审美把关、写博客甚至性能攻坚，就各配一个专职 bot，主 bot 负责调度，人只需要盯住一个入口。

{{< mermaid >}}
flowchart LR
    U["You (Single Entry)"] --> M["Primary Bot (Gemini 4 Neon)"]
    M -->|"Complex / Hard UI"| A["Worker (GPT-6.2 Astra)"]
    M -->|"Routine / QA / Scripts"| S["Worker (GPT-6.2 Sol)"]
    M -->|"Review / Triage / 100x"| B["Specialist Bots"]
    A --> W1["CoW Snapshot 1 (Btrfs / APFS)"]
    S --> W2["CoW Snapshot 2 (Btrfs / APFS)"]
    W1 --> QA["Isolated E2E QA (ego-browser / CUA)"]
    W2 --> QA
    QA -->|"Same-SHA Proof / Cap N Loops"| M
{{< /mermaid >}}

## Don't talk to Astra directly

不要直接跟 GPT-6.2 Astra 对话，你需要找个传话筒。

传话筒优选 Gemini 4 Neon，退一步用 ds flash 也不错。你把模糊的想法和上下文丢给传话筒，让它整理成边界清晰、验收明确的 spec 派给 Astra，干完再由传话筒收口汇报。直接跟 Astra 硬聊反而容易卡壳、拉扯半天，隔一层传话筒，双方都省心。

## No worktree, Yes CoW

多 worker 并行最烦的不是写代码，是准备环境。新建的 `git worktree` 不会把原目录里装好的依赖和本地构建缓存带过去。项目稍微大点，光等 `pnpm install` 就能把并行省下来的时间吃回去。

我的做法是在 CoW 文件系统上克隆已经准备好的工作区：

- Linux（Btrfs）下用 `btrfs subvolume snapshot <src> <dst>`（或 `cp -a --reflink=always`），删的时候用 `btrfs subvolume delete <dst>`，不要用 `rm -rf`。
- macOS（APFS）下用 `cp -cR`。

克隆成功后，代码、`node_modules` 和构建缓存可以先共用已有的数据块，进去切新分支就能开工。文件系统元数据、后续改动和新生成的文件照样占空间。

这里有几个实操坑要注意：

1. GNU `cp` 用 `--reflink=always`，不支持就报错停下来。[macOS 的 `cp -cR`](https://github.com/apple-oss-distributions/file_cmds/blob/main/cp/cp.1) 克隆不成可能退回普通复制，命令成功不代表走了 CoW。先在目标卷上确认支持克隆，再复制大目录。源目录也得是有独立 `.git` 的正常仓库，别拿 linked worktree 当 CoW 源，它的 `.git` 还指着原 worktree 的元数据。
2. 用 pnpm 时，要保证 `store-dir` 和工作区在同一个 CoW 分区，别把 `package-import-method` 锁死成 `hardlink`（Btrfs 不同 subvolume 之间不支持跨子卷 hardlink），保持默认 `auto` 或 `clone-or-copy` 才能正常走 reflink。
3. pnpm 10 如果残留过旧版 `virtual-store-dir=node_modules/.pnpm` 配置，或者全局 `store-dir` 路径不统一，会报 `ERR_PNPM_UNEXPECTED_VIRTUAL_STORE` 或 `ERR_PNPM_UNEXPECTED_STORE`，提前清干净最省事。

**12 月补记：** 有一次只克隆了 `.git`，再把目标提交检出来。这样能隔离 Git 元数据，但新目录是冷的，已经装好的依赖和构建产物没跟过来。那次 pnpm 日志里是 `downloaded 0`，`node_modules` 还是重新建了一遍。[`packageImportMethod: clone`](https://pnpm.io/settings/node-modules#packageimportmethod) 管的是包从 store 怎么进 `node_modules`，不管安装会不会发生。

做短实验，我现在优先复用已经准备好、锁文件对得上的隔离副本。跑命令前想让缺依赖直接报错，pnpm 11.1.1 可以这样写：

```sh
pnpm --config.verify-deps-before-run=error run <script>
pnpm --config.verify-deps-before-run=error exec <command>
```

拿一个没装依赖的小项目离线试过，`run` 和 `exec` 都在执行前报 `ERR_PNPM_VERIFY_DEPS_BEFORE_RUN`，没生成 `node_modules`。[11.1.1 对应源码](https://github.com/pnpm/pnpm/blob/v11.1.1/exec/commands/src/runDepsStatusCheck.ts#L19-L60)里，`error` 分支直接报错。这个参数只管这一次调用，脚本里另起的 pnpm 也得自己加，显式 `pnpm install` 不归它管。

要接力的补丁和验证收据连同校验值另存，别只留在那个随手就会删掉的实验目录里。

## 别吝啬 Token，许愿 N 个解再 N 选 1

有了 CoW 零拷贝工作区之后，并行试错的边际成本很低。单线程让一个模型反复改同一套方案，很容易越改越僵，没必要逼着一个 agent 交出唯一最优解，直接许愿 N 个解，跑完 N 选 1。

这招在 UI 方案探索上尤其好用。拿不准布局或交互风格时，直接拉 3 到 5 个隔离工作区，派不同 worker（甚至混用不同模型）同时实现，最后把成品摆在一起看实际渲染效果，挑最顺眼的那版合进去，剩下的快照一条命令删掉，省心得多。

## 给 Agentic loops 设上限

并发跑起来之后，得先装好刹车，别让 agent 陷入无休止的自我修复循环。模型在同一个坑里连续改两三次都过不去，大概率是方向错了或者缺外部信息，继续放任它 loop 只会空烧 token。

具体上限 N 设多少，取决于任务类型和你的钱包。我自己的常规 PR 修复循环默认卡在 2 次，超过就停手把现场交给人判断；同时在派活 spec 里写清授权边界——可逆的常规改动允许 worker 自主推进到验证完成，只在真实阻塞、重大范围变更或不可逆高风险操作时才停下来问人。

## 独立自主的端到端验收环境

只看单测绿了就合并，多 agent 并行时很容易翻车。要让 worker 自己跑完端到端验收，前提是验收环境本身能隔离并发。

我们现在的策略是把 CoW 工作区和独立运行环境绑在一起：每个验收实例分配独立的端口、数据目录、锁文件和隔离/无头显示环境，多个桌面端或 Web 实例同时跑验收，既不抢宿主机焦点，也不会互相撞端口。验收交付必须附带同一 commit SHA 下的实测结果和截图，过不了就直接打回。

## 浏览器和桌面自动化，CUA 和 ego 更顺手

在端到端验收和日常网页操作里，我目前把两类工具拆开用：

- 网页自动化优先用 `ego-browser`（ego lite），直接走浏览器接口读页面结构和执行操作。
- 跨应用、系统弹窗和原生桌面窗口，走 Computer Use（CUA），直接读系统无障碍树来操作。

两者各司其职，比硬拿一套方案通吃稳得多。

## 及时清理 `/tmp`、`/var/tmp` 和 `/dev/shm`

高并发加上频繁跑端到端验收，测试数据库、Electron 下载包、Vite 缓存、验收截图和临时构建产物会以肉眼可见的速度把 `/tmp`、`/var/tmp` 和 Linux 的 `/dev/shm` 填满。我之前在四台机器（Linux + macOS）上集中清过一次，单次按 `du` 净释放了 19.96 GiB；后来改成定时巡检，单次也能清出 5.85 GiB。

清理别搞粗暴的通配 `rm -rf`，容易误杀正在跑的 worker 或服务。我现在的做法是交给定时任务按固定规程跑：清理前先用 `df` 和 `du` 盘点，删之前对候选目录用 `lsof` / `fuser` 检查活跃进程、工作目录、mmap、socket 和锁文件，只要命中任意活跃路径就整目录跳过，删完再二次测一遍释放量。

## 用 Tailscale 绕开默认的 relay

手机远程连家里的 Linux 主力机和 macOS 机器并不是刚需，我折腾这条链路主要是因为 Orca 默认的 relay 体验比较扯，而我又懒得自己去搭一套自建 relay，干脆直接上 Tailscale：

{{< mermaid >}}
flowchart LR
    P["Android Phone"] --> SB["sing-box (Single VPN Slot)"]
    SB -->|"Proxy Rules"| INET["Internet"]
    SB -->|"Tailscale Endpoint + DNS"| TN["Tailnet"]
    TN --> ARCH["Arch Linux (Orca)"]
    TN --> MAC["macOS (Orca)"]
{{< /mermaid >}}

Android 上有一个老坑：系统 VPN 同一时间只能独占一个，开了梯子就开不了 Tailscale 客户端。我的解法是直接在手机端 sing-box 里配置原生的 `endpoints`（`type: "tailscale"`），再配一个 `type: "tailscale"` 的 DNS server（打开 `accept_search_domain`）和对应路由规则，把梯子和 Tailscale 二合一。平时梯子本来就是常开的，顺带连上内网所有机器，出门在外拿手机也能稳稳给不同机器上的 bot 派活。

## 留一点不切实际的理想

工具链搭顺了以后，很容易陷入只用 AI 修修补补、写 CRUD 的惯性里。其实可以专门给“不切实际的理想”留一个坑位——比如我专门建了一个专职性能优化的 bot，给它的定位就是砍掉 80% 以上冗余代码、把性能拉到 100x。看着它真把以前想都不敢想的改造一步步拆出来跑通，那种感觉挺奇妙的。万一真实现了呢，先启动再说。

不过现阶段跑这类 100x 愿望一定要点名用 Gemini 4 Neon，别的模型都不太好使，特别是不要用 GPT-6.2 Astra，你会变得不幸。
