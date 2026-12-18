#!/usr/bin/env bash
# Interactive Abyss TUI smoke matrix via pty-drive.py (offline faux/faux-1).
set -u
ROOT="${ABYSS_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$ROOT" || exit 2
SD="$(mktemp -d)"
export ABYSS_HOME="$SD"
PY=(python3 scripts/smoke/pty-drive.py)
ENTRY=(node_modules/.bin/tsx --tsconfig tsconfig.json apps/cli/src/abyss.ts -i --no-predict)
W="${TUI_WAIT:-10}"
pass=0
fail=0

tc() {
	local name="$1"
	shift
	if "${PY[@]}" "$@" >/tmp/abyss-tui-"$name".log 2>&1; then
		echo "PASS $name"
		pass=$((pass + 1))
	else
		echo "FAIL $name"
		sed 's/^/    /' /tmp/abyss-tui-"$name".log | head -6
		fail=$((fail + 1))
	fi
}

tc startup      --wait "$W" --expect "ABYSS" --expect "/sudoprompt" --reject "TypeError" \
                --keys 'C-c|C-c' -- "${ENTRY[@]}"
tc input-echo   --wait "$W" --expect "hello world" --reject "TypeError" \
                --keys 'hello world|SLEEP:0.4|C-c|C-c' -- "${ENTRY[@]}"
tc slash        --wait "$W" --expect "sudoprompt" --reject "TypeError" \
                --keys '/sudo|SLEEP:0.5|C-c|C-c' -- "${ENTRY[@]}"
tc at-file      --wait "$W" --reject "Cannot" --reject "TypeError" \
                --keys '@|SLEEP:0.5|C-c|C-c' -- "${ENTRY[@]}"
tc bang-shell   --wait "$W" --reject "Cannot" --reject "TypeError" \
                --keys '!ls|SLEEP:0.5|C-c|C-c' -- "${ENTRY[@]}"
tc resize-80    --wait "$W" --cols 80 --rows 24 --expect "ABYSS" --reject "TypeError" \
                --keys 'C-c|C-c' -- "${ENTRY[@]}"
tc resize-cycle --wait "$W" --cols 100 --rows 40 --reject "Cannot" --reject "TypeError" --expect "ABYSS" \
                --keys 'RESIZE:80x24|SLEEP:0.6|RESIZE:100x40|SLEEP:0.6|C-c|C-c' -- "${ENTRY[@]}"

echo "---- TUI matrix: PASS=$pass FAIL=$fail ----"
rm -rf "$SD"
[ "$fail" -eq 0 ]
