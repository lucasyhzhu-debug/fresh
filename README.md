# fresh

A Claude Code skill that fires a prompt **exactly when your next 5-hour usage window resets** — so your biggest runs start with a full tank.

```
/fresh <prompt text | path/to/prompt.md> [--clear] [--at HH:MM] [--now]
```

## Why

Claude usage limits work in 5-hour blocks. Kick off a heavy run 20 minutes before a reset and you burn the stub of the old window, hit the limit, and stall. `fresh` detects the next reset from the **authoritative** source — Anthropic's `five_hour.resets_at` (the same value the REPL's 5h usage line shows), with [ccusage](https://github.com/ryoppippi/ccusage) as a labeled fallback — and schedules your prompt for reset **+ 2 minutes** — the +2 matters, because one-shot crons can fire up to 90 seconds early and land your run in the old, exhausted window.

Two modes:

| Mode | What happens | Needs |
|---|---|---|
| **default** | One-shot cron injects the prompt into your *current* session — context preserved | Session left open |
| **`--clear`** | Task Scheduler launches a brand-new headless `claude -p` session — fresh context *and* fresh quota | Machine awake |

Pairs well with plan-then-execute workflows: queue your handoff file (`/fresh .claude/handoff/execute-my-plan.md --clear`) and the execution starts the moment a full window opens.

## Install

```bash
npx skills add lucasyhzhu-debug/fresh
```

or manually:

```bash
git clone https://github.com/lucasyhzhu-debug/fresh ~/.claude/skills/fresh
```

## Usage

```
/fresh "run the full e2e suite and fix what breaks"
/fresh .claude/handoff/execute_v0-8.md --clear
/fresh "resume the migration" --at 14:00
/fresh "continue" --now
```

- A file argument schedules `Execute the instructions in <path>` — the file is read at fire time, not queue time.
- `--at HH:MM` overrides detection (local time).
- `--now` runs immediately (useful when no block is active — there's no "next reset" to wait for).

## Notes & caveats

- **Windows-first.** `--clear` mode uses `schtasks`; on macOS/Linux the skill says to use `at`/`launchd` instead, but that path is less travelled.
- Headless runs default to `--permission-mode acceptEdits`; unattended Bash/git needs `--dangerously-skip-permissions`, which is your call to make.
- Reset detection reads `five_hour.resets_at` (status-line cache → live `/api/oauth/usage`), falling back to `npx ccusage@latest` (labeled, may be early). Offline or rate-limited, fall back to `--at` (your reset time is shown by `/usage`).
- Scheduled tasks self-delete after firing; logs land in `tmp/fresh-run-<id>.log`, resumable with `claude --resume`.

## License

MIT © Lucas Zhu

Part of [Lucas's open-source Claude Code skills](https://github.com/lucasyhzhu-debug/claude-skills).
