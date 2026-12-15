---
title: "Giving a Small Local Model High Thinking Effort Is Asking for Trouble"
slug: "small-model-high-thinking"
date: "2026-12-16T01:15:00+08:00"
tags: ["llm", "agent", "inference"]
description: "A small local model spent 64 minutes cross-checking citations against a multi-thousand-page PDF while the UI showed 1,100+ tok/s. Batching lookups by page index, capping thinking effort at medium, and deferring punctuation fixes cuts both round trips and context bloat."
---

Saw a textbook case recently: a small local model was tasked with revising a draft against a multi-thousand-page PDF—looking up details via an index, cross-checking every citation against its cited source, and tidying up punctuation and formatting along the way. After 64 minutes it still hadn't finished, even though the UI kept showing `1,100+ tok/s` in the top-right corner.

That number mixes prefill and decode together. Feed the model a large chunk of source text and the input tokens alone inflate the counter—it is nowhere near actual output speed.

| Metric | At 64 Minutes |
| --- | ---: |
| Time spent waiting on the model | 56 min 50 s |
| Total requests | 118 |
| Average per request | 29 s |
| Context length | ~790K tokens |
| Thinking share of output tokens | ~70% |

Take citation checking. If the model flips to the cited page, finds the passage, and confirms the meaning matches, it moves on. The trouble starts when the passage isn't there.

It wonders if the page number is off, checks two pages before and after, still finds nothing, picks a few keywords to grep the whole document, gets multiple similar hits, and reads surrounding context for each one. Half an hour later, the citation is still unresolved and the rest of the draft hasn't even been touched.

All it really needed to do there was leave a quick note: "Not found on this page."

Giving a small model high thinking effort is like letting an overeager intern improvise—it usually makes things worse. Especially when the stopping condition isn't explicit, more thinking budget just means more hesitation and self-inflicted detours.

## How Many Model Calls Should One Citation Take

Letting the model wrestle a multi-thousand-page PDF dump with `head` and `grep` makes each `grep` fast, sure. The catch is that every search result triggers another model call to read the output and decide the next shell command. After a few round trips, pages of irrelevant snippets pile up in context.

What about adding concurrency? Checking independent citations in parallel cuts wall time, but it does not reduce the number of loops—and splitting work carelessly can actually increase them.

Suppose five citations in the draft all point to the same page. Five parallel workers will look up that page five times and feed the same source text into context five times. Instead, list all citations upfront, let a script fetch the source pages by index, and hand one page plus all five citations to the model in a single pass. Anything that doesn't match gets flagged for manual follow-up while the rest of the draft moves forward.

{{< mermaid >}}
flowchart TD
    A["Index PDF by Page"] --> C["Script Fetches Source Pages by Checklist"]
    B["Extract Citations & Sources From Draft"] --> C
    C --> D["Verify Same-Page Citations Together"]
    D -->|Match| E["Rewrite Section by Section"]
    D -->|Mismatch| F["Flag & Verify Separately"]
    F --> H["Patch Affected Sections"]
    H --> G
    E --> G["Final Pass: Punctuation & Formatting"]
{{< /mermaid >}}

During section-by-section rewrites, pass only the current section and its verification notes. Leave punctuation and formatting for the final pass—there is no point agonizing over a comma in a paragraph that might get deleted two steps later.

When a long task drags and the bottleneck isn't obvious, drop the per-request latency and context-growth stats into a stronger model like Codex as an observer. Let it point out where time and context are ballooning, then turn the repeated tool calls into a script or a skill. I did something similar for code search with [fast-context](https://github.com/ferstar/fast-context).

As for the small local model itself, `medium` thinking effort is the ceiling for this kind of work.
