---
title: "After Handing Everything Over to Bots"
slug: "after-goodbye-sessions-hello-bots"
date: "2026-12-16T11:10:00+08:00"
tags: ["vibe-coding", "ade", "orca", "ai-agent", "essay"]
description: "A short follow-up to Goodbye Sessions, Hello Bots: once I finally let go of micromanaging and let the bots handle everything, the friction vanished—leaving approval fatigue and a strange weightlessness."
---

A few days ago I wrote [Goodbye Sessions, Hello Bots](/en/posts/goodbye-sessions-hello-bots/). In truth, that Orca bot setup had been ready for a while—I just couldn't let go of my micromanagement habit and kept jumping in to tweak a few lines or babysit a terminal. Recently I finally took my hands off the wheel, and before the novelty even wore off, I started feeling oddly down.

The clearest moment happened two days ago. Optimizing multi-slot concurrency on my local inference engine used to mean reading profiler traces, tweaking kernels, rerunning benchmarks, and debugging past midnight. This time I just described what I wanted. The bots cloned snapshots, edited the code, ran multiple benchmark rounds, and handed back a clean summary table of throughput, VRAM, and bitwise checks—with two buttons underneath waiting for my approval. I glanced at the numbers, clicked confirm, closed the card, and felt nothing at all.

Without noticing, every engineering project had turned into a dull ReAct loop: notice something looks off, ask AI to look at it, let it run for a while, then ask AI if it can optimize further.

I suddenly felt like I had nothing left to write about. And it wasn't just blogging—the joy of tinkering itself had changed. Every post I used to write came out of friction: digging through docs, staring at stack traces, hitting dead ends until something finally clicked. Now all of that happens quietly behind a terminal, and all that lands on my desk are comparison tables and approval cards. Without friction, a day's work feels less like building and more like managing a room full of contractors—just approval fatigue.

It didn't just drain the urge to write; it hollowed out the sense of craft.

Watching a few bots spin up CoW snapshots, write code, and finish end-to-end verification in isolated environments makes it hard not to feel uneasy about years of accumulated debugging habits and engineering muscle memory. Sure, the remaining work—setting boundaries, defining acceptance criteria, and taking responsibility when production breaks—still needs someone who knows the system. The problem is that those were never the parts I got into engineering to enjoy. The hands-on work I actually loved got taken away, leaving behind the approvals, management, and accountability I always tried to avoid.

At the end of the last post, I said: what if those unrealistic ambitions actually work? Might as well kick them off. Now the machine is really running—even the draft of this essay complaining about having nothing to write got tossed straight to a bot. No point pretending I'll go back to micromanaging anything. I've fully given in: Bot first.
