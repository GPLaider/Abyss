# scripts/smoke — Abyss Smoke Scripts

Lightweight direct (non-TTY) and interactive PTY smoke scripts for verifying `apps/cli/src/abyss.ts` offline against the built-in `faux/faux-1` provider.

## Prerequisites

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build:offline
```

All smoke scripts isolate `$ABYSS_HOME` in a temporary directory and run against `faux/faux-1` by default (zero network calls, zero credentials required).

## Scripts

| Script | Purpose |
| --- | --- |
| `pty-drive.py` | Generic PTY driver: launches the TUI, sends key sequences, strips ANSI for screen assertions, and cleans up the entire process group with `killpg`. |
| `smoke-direct.sh` | Non-TTY CLI smoke: `--version`, `--help`, `--models`, offline `faux/faux-1` single turn, and `--usage` JSON output. |
| `tui-matrix.sh` | Interactive TUI matrix: startup render, input echo, `/` slash commands, `/sudoprompt`, `/connect`, `@` file completion, `!` shell mode, and 80×24 resize. |

## Run

```bash
bash scripts/smoke/smoke-direct.sh
bash scripts/smoke/tui-matrix.sh

# Single PTY case:
ABYSS_HOME="$(mktemp -d)" python3 scripts/smoke/pty-drive.py --wait 8 \
  --expect "ABYSS" --expect "/sudoprompt" --reject "TypeError" \
  --keys 'hello|SLEEP:0.4|C-c|C-c' \
  -- node_modules/.bin/tsx --tsconfig tsconfig.json apps/cli/src/abyss.ts -i --no-predict
```
