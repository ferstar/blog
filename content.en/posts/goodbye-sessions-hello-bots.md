---
title: "Goodbye Sessions, Hello Bots"
slug: "goodbye-sessions-hello-bots"
date: "2026-12-09T11:10:00+08:00"
tags: ["vibe-coding", "ade", "orca", "btrfs", "cow", "tailscale", "sing-box", "ai-agent"]
description: "10 advanced vibe coding and ADE practices for heavy multi-agent users: single primary bot orchestration, CoW zero-copy workspaces, N-to-1 parallel exploration, loop caps, isolated E2E QA, disk hygiene, and sing-box + Tailscale remote dispatch."
---

Running seven or eight terminal sessions with coding agents in parallel sounds productive until you actually live in it. The human brain isn't built for multithreading—at least mine isn't. Juggling sessions manually caps out at around 4 concurrent threads for me; anything beyond that leaves my brain fried by the end of the day, and I end up acting as a human router between agents.

This post skips setup and basics—I assume you already run multi-agent coding workflows. Although I use Orca day to day, these are general vibe coding practices that apply to any ADE. Buckle up; this might burn some tokens.

> I am not a native English speaker; this article was translated by AI.

## One Bot to Rule Them All

Forget sessions. Talk to one primary bot.

Put a fast, strong long-context coordinator like Gemini 4 Neon on the primary bot, with one hard rule: never let it write code itself. Its job is to take requirements, break down work, dispatch to workers and specialist bots, and report back.

I document each model's strengths in the primary bot's dispatch rules so it routes by task complexity:

- Complex architecture, deep debugging, hard implementation, and intricate UI polish go to GPT-6.2 Astra.
- Routine coding, standard verification, and scripting go to GPT-6.2 Sol.

The primary bot keeps a clean global view while workers absorb the heavy lifting. For code reviews, scheduled triage, UI aesthetics, blogging, or performance overhauls, spin up dedicated specialist bots—the primary bot coordinates them all, and you only watch one entry point.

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

## Don't Talk to Astra Directly

Don't talk to GPT-6.2 Astra directly. Put a relay in front of it.

Gemini 4 Neon is the best choice for this role, and DeepSeek Flash is a solid fallback. Hand your rough ideas and context to the relay bot, let it turn them into a crisp spec with clear boundaries and acceptance criteria for Astra, and let it summarize the result when Astra finishes. Talking to Astra directly often turns into tedious back-and-forth; a relay layer saves everyone's sanity.

## No worktree, Yes CoW

The real friction in parallel workers isn't writing code; it's spinning up environments. A fresh `git worktree` does not bring along the existing checkout’s installed dependencies or local build cache. On a non-trivial repo, waiting for `pnpm install` can eat up the time parallelism saved.

I clone a prepared workspace on a CoW filesystem instead:

- On Linux (Btrfs): `btrfs subvolume snapshot <src> <dst>` (or `cp -a --reflink=always`), and clean up with `btrfs subvolume delete <dst>` rather than `rm -rf`.
- On macOS (APFS): `cp -cR`.

With a successful clone, the source files, `node_modules`, and build caches can initially share their existing data blocks, so I can switch branches and get to work. Filesystem metadata, later edits, and newly generated files still take up space.

A few practical gotchas:

1. With GNU `cp`, use `--reflink=always` to fail if cloning is unsupported. [macOS `cp -cR`](https://github.com/apple-oss-distributions/file_cmds/blob/main/cp/cp.1) can fall back to a regular copy, so a zero exit code does not prove that it cloned anything. Check cloning support on the target volume before copying a large directory. Use a normal repository with its own `.git`, not a linked worktree whose `.git` still points back to the original worktree metadata.
2. With pnpm, keep `store-dir` on the same CoW partition as your workspaces, and don't force `package-import-method=hardlink` (Btrfs does not support hardlinks across subvolumes). Leave it at `auto` or `clone-or-copy` so reflink works cleanly.
3. On pnpm 10, stale `virtual-store-dir=node_modules/.pnpm` entries or mismatched global `store-dir` paths trigger `ERR_PNPM_UNEXPECTED_VIRTUAL_STORE` or `ERR_PNPM_UNEXPECTED_STORE`. Clean those up upfront.

**December follow-up:** In one run I cloned only `.git` and checked out the target commit into a fresh directory. That isolated the Git metadata, but it did not bring along installed dependencies or build outputs. pnpm reported `downloaded 0` and still recreated `node_modules`. [`packageImportMethod: clone`](https://pnpm.io/settings/node-modules#packageimportmethod) controls how packages get from the store into `node_modules`, not whether an install runs.

For short experiments I now prefer an already prepared, isolated workspace that matches the lockfile. With pnpm 11.1.1, use these commands to fail fast when dependencies are missing:

```sh
pnpm --config.verify-deps-before-run=error run <script>
pnpm --config.verify-deps-before-run=error exec <command>
```

In an offline test project with no dependencies installed, both commands reported `ERR_PNPM_VERIFY_DEPS_BEFORE_RUN` before executing the requested script or command and did not create `node_modules`. In [the source for 11.1.1](https://github.com/pnpm/pnpm/blob/v11.1.1/exec/commands/src/runDepsStatusCheck.ts#L19-L60), the `error` branch throws immediately. The flag protects only that invocation. Add it to any nested pnpm invocation too; it does not block an explicit `pnpm install`.

Keep patches and verification receipts you plan to hand off, along with their checksums, somewhere outside the disposable experiment directory.

## Don't Be Stingy with Tokens: Ask for N Solutions and Pick 1

Once CoW zero-copy workspaces make branching nearly free, parallel exploration becomes cheap. Pushing one model to iteratively polish a single draft often locks it into a local minimum. Instead of demanding one optimal answer, ask for N solutions and pick the best one.

This shines in UI exploration. When you aren't sure about a layout or interaction style, spin up 3 to 5 isolated snapshots, dispatch workers (even mixing models) in parallel, compare the rendered results side by side, merge the winner, and delete the remaining snapshots in one command.

## Cap Your Agentic Loops

Once parallelism is running, add brakes. Never let an agent spin in an unbounded self-repair loop. If a model fails to fix the same issue after two or three attempts, it's usually heading in the wrong direction or missing external context—letting it keep looping only burns tokens.

The exact cap N depends on the task and your token budget. My default PR fix loop is capped at 2 attempts before handing control back to me. In dispatch specs, I also draw clear autonomy boundaries: workers can proceed through full verification on reversible changes, and only stop to ask on genuine blockers, major scope shifts, or irreversible high-risk actions.

## Autonomous End-to-End Verification Environments

Merging on green unit tests alone breaks down fast under multi-agent concurrency. For workers to run end-to-end verification autonomously, the verification environment itself must support isolated parallelism.

My setup pairs each CoW workspace with an isolated runtime: dedicated ports, data directories, lock files, and headless or isolated display sessions. Multiple desktop or web instances can run verification concurrently without stealing host focus or colliding on ports. Every verification handoff must include test evidence and screenshots tied to the exact commit SHA—anything less gets sent back.

## CUA and ego for Browser and Desktop Automation

For end-to-end verification and web tasks, I split automation across two tools:

- Use `ego-browser` (ego lite) first for web automation, interacting directly through the browser interface to inspect page structure and drive actions.
- Use Computer Use (CUA) for cross-app flows, system dialogs, and native desktop windows via the OS accessibility tree.

Letting each tool handle what it's built for is far more reliable than forcing one to do everything.

## Clean Up `/tmp`, `/var/tmp`, and `/dev/shm` Regularly

High concurrency plus frequent end-to-end verification fills `/tmp`, `/var/tmp`, and Linux `/dev/shm` quickly with test databases, Electron downloads, Vite caches, screenshots, and build artifacts. One cleanup pass across four machines (Linux and macOS) reclaimed 19.96 GiB by `du`; even routine scheduled sweeps regularly free around 5.85 GiB.

Avoid blind wildcard `rm -rf`, which can kill live workers or services. Run a scheduled cleanup with a strict checklist: measure with `df` and `du` first, inspect candidate paths with `lsof` / `fuser` for active processes, working directories, mmaps, sockets, and lock files, skip any directory with an active reference, and measure again afterward.

## Use Tailscale to Bypass the Default Relay

Controlling home Linux and macOS machines from a phone isn't strictly mandatory, but Orca's default relay can be flaky and I didn't want to maintain a self-hosted relay. Tailscale solves it cleanly:

{{< mermaid >}}
flowchart LR
    P["Android Phone"] --> SB["sing-box (Single VPN Slot)"]
    SB -->|"Proxy Rules"| INET["Internet"]
    SB -->|"Tailscale Endpoint + DNS"| TN["Tailnet"]
    TN --> ARCH["Arch Linux (Orca)"]
    TN --> MAC["macOS (Orca)"]
{{< /mermaid >}}

Android has a well-known limitation: only one VPN slot can be active at a time, so running a proxy app blocks the standalone Tailscale client. My workaround is configuring sing-box's native `endpoints` (`type: "tailscale"`) directly on the phone, paired with a `type: "tailscale"` DNS server (`accept_search_domain: true`) and routing rules. Since the proxy is always on anyway, combining both into sing-box connects every machine on the tailnet and lets me dispatch tasks to bots across devices from anywhere.

## Keep Room for Unrealistic Ambitions

Once your toolchain runs smoothly, it's easy to settle into using AI only for bug fixes and CRUD. Leave a dedicated slot for ambitious bets—I created a specialist performance-optimization bot whose sole brief is cutting 80%+ redundant code and pushing performance by 100x. Watching it break down and validate refactors I previously wouldn't have dared start is genuinely fun. What if it actually works? Might as well kick it off.

Right now, though, you specifically want Gemini 4 Neon for these 100x bets—other models don't cut it, and definitely don't use GPT-6.2 Astra here or you're going to have a bad time.
