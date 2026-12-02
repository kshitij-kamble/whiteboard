---
name: story
description: Capture and manage resume and interview stories in docs/career/ (git-ignored, private). Use for /story. Suggest it (once) when something resume-worthy happens - an ADR is accepted, a hard bug is found and fixed, a performance number is measured, a plan is reversed for a good reason, or an arc reaches reconcile.
---

# /story

The user is putting this project on their resume. This skill keeps the material
they'll need in interviews: stories they can tell, and the resume bullets drawn
from them.

Everything lives in `docs/career/`, which is **git-ignored**. The GitHub repo is
public; these notes are not. Never move them into a tracked path, quote them in
commits, issues or PRs, or publish them anywhere without the user asking.

```
docs/career/
  README.md                    # this format, for the user
  bullets.md                   # curated resume bullets, each linking to stories
  stories/YYYY-MM-DD-<slug>.md # one story per file
```

If `docs/career/` is missing (fresh clone), recreate it from the templates below.

## Subcommands

| Form | Behavior |
|---|---|
| `/story` | Same as `/story list`. |
| `/story list [tag]` | Table of stories: date, title, tags, `built-by`. |
| `/story add <slug>` | Draft a new story from the conversation and repo (below), show it, write it after the user confirms. |
| `/story show <slug>` | Print the story. |
| `/story bullets` | Redraft `bullets.md` from all stories. Show the diff; the user picks. |
| `/story prep <question>` | Find the stories that answer an interview question and outline the answer from each. Flag any part the user didn't build. |

## Drafting a story

Pull facts from the repo, not memory: arc phase files (`docs/phases/`), ADRs
(`docs/adr/`), `docs/activity.md`, `git log`, test output, and the conversation.
Ask the user only for what can't be found: mainly their own reasoning and what
they'd do differently.

- **Numbers beat adjectives.** Tests, frame times, message sizes, lines removed,
  latency, number of clients. If there's no number yet, say what to measure.
- **`built-by` must be honest.** `user`, `claude`, or `both`, with a line on who
  did what. Interviewers dig; a story the user can't defend hurts more than a
  missing one. Use the arc's `implement.md` notes and git history to decide.
- Keep each section short. A story is notes to speak from, not an essay.

## When to suggest a story

Suggest once, in one line, then drop it. Good moments:

- An ADR is accepted (a trade-off story).
- A bug took real digging (a debugging story).
- A performance or scale number is measured (an impact story).
- A plan was reversed in `implement.md` (a "changed my mind" story).
- `/arc reconcile` (harvest: list candidate stories from the arc).

Not for routine work, typos or plumbing.

## Story template

```markdown
---
title: <what you'd call it in an interview>
date: YYYY-MM-DD
arc: <phase folder, or ->
tags: [<e.g. math, rendering, real-time, debugging, trade-off, performance, testing>]
built-by: user | claude | both
answers:
  - <interview question this story answers>
---

## Situation
<one or two lines of context>

## Problem
<what was hard, specifically>

## Options
<what was considered, and why each was or wasn't picked>

## What I did
<the decision and how it was built. Name who wrote what if built-by isn't user.>

## Result
<numbers where possible: tests, timings, behaviour>

## What I'd do differently

## Evidence
<files, commits, ADRs, tests to point at>
```

## bullets.md template

```markdown
# Resume bullets

Pick 3-5 for the resume. Each starts with a verb, has a number where possible,
and links to the story that backs it.

- <bullet> ([story](stories/<file>.md))
```
