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
npx ccusage@latest blocks --active --json
```

Take the active block's `endTime` — that is the reset. **It is UTC ISO; convert to local time** before building any schedule. Windows resets on the hour (block start is floored to the UTC hour), so expect `HH:00`.

- `--at HH:MM` given → skip detection, use that (local time).
- `ccusage` unavailable (offline, npx failure) → ask the user for the reset time (`/usage` in the REPL shows it — that's a user-side command, the agent can't run it) and proceed as if `--at`.
- **No active block** (user idle >5h): there is no "next reset" — a new window starts with the next message. Run the prompt **now** (or confirm with the user if it wasn't `--now`). `--now` always means run immediately. With `--clear`, "now" = execute the runner directly (`cmd /c tmp\fresh-run-<id>.cmd`), no schtasks — fresh-session semantics still apply.
- Sanity check: suggest the user eyeball `/usage` in the REPL (agent cannot run it) and confirm it matches the detected reset.

**Always schedule at reset + 2 minutes.** This is load-bearing: one-shot crons landing on `:00`/`:30` fire up to 90 s EARLY, which would land the message in the *old, exhausted* window. `+2 min` also satisfies the off-minute rule.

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

Use a unique id per queued job — `<id>` = `MMDD-HHMM` of the fire time — so two queued `/fresh` runs never overwrite each other's task or files.

1. If the prompt is inline text, write it to `tmp/fresh-prompt-<id>.md` in the project.
2. Write a runner — **never inline the command in `/TR`** (schtasks quoting breaks). Last line self-deletes the task (one-shot schtasks don't clean up):

```bat
@echo off
cd /d "<project dir>"
type "<abs prompt file>" | claude -p --permission-mode acceptEdits > "tmp\fresh-run-<id>.log" 2>&1
schtasks /Delete /TN ClaudeFresh-<id> /F >nul 2>&1
```
Save as `tmp\fresh-run-<id>.cmd`.

3. Schedule it:

```powershell
schtasks /Create /TN ClaudeFresh-<id> /F /SC ONCE /SD MM/DD/YYYY /ST HH:02 /TR "cmd /c \"<abs path>\tmp\fresh-run-<id>.cmd\""
```

4. Tell the user:
   - Output streams to `tmp/fresh-run-<id>.log`; continue interactively later with `claude --resume` (newest session).
   - `acceptEdits` is the default; if the plan needs unattended Bash/git, offer `--dangerously-skip-permissions` as their explicit call.
   - The task self-deletes after firing; cancel early with `schtasks /Delete /TN ClaudeFresh-<id> /F`.
   - Machine must be awake at fire time.

(Non-Windows: same flow, schedule the runner with `at` / `launchd` instead of schtasks.)

## Quick reference

| Situation | Action |
|---|---|
| Active block exists | Schedule at local(`endTime`) + 2 min |
| No active block | Run now — next message starts a fresh window |
| `--clear` | Runner `.cmd` + schtasks → new `claude -p` session |
| Default | `CronCreate` one-shot, `durable: true` |
| Prompt is a file | Reference the file path, don't inline contents |

## Common mistakes

- **Scheduling at exactly `:00`** → early-fire jitter burns the old window. Always +2 min.
- **Treating `endTime` as local** → it's UTC. Convert.
- **Inline schtasks `/TR` command with nested quotes** → silently broken task. Use the runner file.
- **`claude -p` without a permission mode** → stalls on first edit approval in a headless run.
- **CronCreate without `durable: true`** → job dies if the session restarts before reset.
- **Fabricating a reset time when no block is active** → there isn't one; the next message defines it.
- **Fixed task/file names** → a second `/fresh --clear` silently clobbers the first (`/F` forces). Suffix everything with the `<id>`.
