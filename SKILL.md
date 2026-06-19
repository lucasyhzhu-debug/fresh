---
name: fresh
description: Use when the user wants a prompt, plan, or message to execute exactly when the next Claude 5-hour usage-limit window resets — e.g. "/fresh <prompt|file> [--clear]", "run this at my next reset", "start the plan when my limit resets", "queue this for when usage resets". Also when rate-limited and wanting work to auto-start the moment quota returns.
---

# Fresh — execute a prompt at the next 5h usage reset

## Overview

Detect the next 5-hour usage-window reset and fire a prompt at it, so a long run gets a **full fresh quota window**. Two modes:

- **Default (same session):** one-shot `CronCreate` injects the prompt into the current session. Context is preserved.
- **`--clear` (fresh session):** Windows Task Scheduler launches a brand-new headless `claude -p` session at reset. Fresh context window + fresh quota. Survives closing this session. Resumable afterwards.

## Usage

```
/fresh <prompt text | path/to/prompt.md> [--clear] [--at HH:MM] [--now]
```

If the argument is an existing file, the prompt becomes: `Execute the instructions in <absolute path>`. If it *looks* like a path but doesn't exist, stop and ask — don't schedule against a missing file or silently treat it as literal text.

## Step 1 — Find the reset time

```bash
node "$HOME/.claude/skills/fresh/resolve-reset.cjs"   # Windows: node "%USERPROFILE%\.claude\skills\fresh\resolve-reset.cjs"
```

Prints one JSON line: `{reset_utc, reset_local, source, utilization_pct}`. Use **`reset_local`** directly — the resolver already converted from UTC. The `source` field tells you how much to trust it:

| `source` | Meaning | Confidence |
|---|---|---|
| `statusline-cache` | The exact value the **5h usage line** under the REPL shows (Anthropic's `/api/oauth/usage → five_hour.resets_at`, already fetched, cached 60 s). | **Authoritative.** Trust it. |
| `oauth-live` | Same endpoint, fetched live. | **Authoritative.** Trust it. |
| `ccusage-heuristic-EARLY` | Fallback. ccusage **floors the block start down to the UTC hour**, so its `endTime` is a *lower bound* — the real reset is **0–59 min LATER**. Both authoritative sources were unavailable (you're likely rate-limited right now — a 429 on the live endpoint). | **Low.** Do NOT schedule against this blindly — see below. |

**Why this changed:** the old skill used ccusage's `endTime` as the reset. Because ccusage floors the window start to the hour, that value fires *early* — landing the prompt in the old, exhausted window. The 5h line under the REPL is accurate because it reads `five_hour.resets_at`; the resolver reads the **same source** (via the status line's cache, falling back to the live endpoint).

- `--at HH:MM` given → skip the resolver, use that (local time).
- `source: ccusage-heuristic-EARLY` → **don't trust the bare value.** Ask the user to read the **5h reset shown under their REPL** (or `/usage`) and pass it as `--at` — that's the authoritative number the agent can't see when both sources are degraded. If they decline, schedule at `ceil(reset to next :00) + 2 min` (round UP to the next hour) — overshooting starts you slightly late in a *fresh* window; undershooting burns the old one.
- `error` (no source) → ask the user for the reset time (`/usage`) and proceed as if `--at`.
- **No active block / `utilization_pct` ~0** (user idle >5h): there is no "next reset" — a new window starts with the next message. Run the prompt **now** (or confirm with the user if it wasn't `--now`). `--now` always means run immediately. With `--clear`, "now" = execute the runner directly (`cmd /c tmp\fresh-run.cmd`), no schtasks — fresh-session semantics still apply.
- Sanity check: for the authoritative sources, the value already matches the 5h line — no eyeball needed. For the heuristic fallback, always confirm with the user.

**Always schedule at reset + 2 minutes.** This is load-bearing: one-shot crons can fire up to ~90 s EARLY, which would land the message in the *old, exhausted* window. `+2 min` also keeps you off `:00`/`:30` jitter points.

## Step 2a — Default mode (same session)

`CronCreate` one-shot, pinned to the date (load via ToolSearch if deferred):

```js
CronCreate({
  cron: "2 H DoM Mon *",        // local time, reset hour, +2 min
  prompt: "<the user's prompt>",
  recurring: false,
  durable: true                  // reset may be hours away; survive a restart
})
```

Tell the user: fires only while the REPL is open and idle — leave the session running.

## Step 2b — `--clear` mode (fresh session)

1. If the prompt is inline text, write it to `tmp/fresh-prompt.md` in the project.
2. Write a runner — **never inline the command in `/TR`** (schtasks quoting breaks):

```bat
@echo off
cd /d "<project dir>"
type "<abs prompt file>" | claude -p --permission-mode acceptEdits > "tmp\fresh-run.log" 2>&1
```
Save as `tmp\fresh-run.cmd`.

3. Schedule it:

```powershell
schtasks /Create /TN ClaudeFresh /F /SC ONCE /SD MM/DD/YYYY /ST HH:02 /TR "cmd /c \"<abs path>\tmp\fresh-run.cmd\""
```

4. Tell the user:
   - Output streams to `tmp/fresh-run.log`; continue interactively later with `claude --resume` (newest session).
   - `acceptEdits` is the default; if the plan needs unattended Bash/git, offer `--dangerously-skip-permissions` as their explicit call.
   - One-shot schtasks don't self-delete: `schtasks /Delete /TN ClaudeFresh /F` afterwards.
   - Machine must be awake at fire time.

(Non-Windows: same flow, schedule the runner with `at` / `launchd` instead of schtasks.)

## Quick reference

| Situation | Action |
|---|---|
| `source` authoritative (`statusline-cache`/`oauth-live`) | Schedule at `reset_local` + 2 min |
| `source: ccusage-heuristic-EARLY` | Ask user for the 5h-line/`/usage` reset → `--at`; else round up to next `:00` + 2 min |
| No active block / utilization ~0 | Run now — next message starts a fresh window |
| `--clear` | Runner `.cmd` + schtasks → new `claude -p` session |
| Default | `CronCreate` one-shot, `durable: true` |
| Prompt is a file | Reference the file path, don't inline contents |

## Common mistakes

- **Trusting ccusage's `endTime` as the reset** → it floors the block start to the UTC hour, so it fires up to 59 min EARLY into the *old, exhausted* window. This was the root cause of the original "fires before reset" bug. Use the resolver; the authoritative source is `five_hour.resets_at` (what the 5h REPL line shows).
- **Scheduling at exactly `:00`** → early-fire jitter burns the old window. Always +2 min.
- **`reset_local` is already local** — the resolver converts. Don't double-convert.
- **Inline schtasks `/TR` command with nested quotes** → silently broken task. Use the runner file.
- **`claude -p` without a permission mode** → stalls on first edit approval in a headless run.
- **CronCreate without `durable: true`** → job dies if the session restarts before reset.
- **Fixed task/file names** → a second `/fresh --clear` silently clobbers the first (`/F` forces). Suffix everything with the `<id>`.
- **Fabricating a reset time when no block is active** → there isn't one; the next message defines it.
