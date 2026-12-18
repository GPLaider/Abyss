#!/usr/bin/env bash
# Direct (non-TTY) Abyss CLI smoke tests using the offline faux/faux-1 model.
set -u
ROOT="${ABYSS_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$ROOT" || exit 2
SD="$(mktemp -d)"
export ABYSS_HOME="$SD"
ABYSS=(node_modules/.bin/tsx --tsconfig tsconfig.json apps/cli/src/abyss.ts)
pass=0
fail=0

runq() {
	local name="$1" want="$2"
	shift 2
	[ "$1" = "--" ] && shift
	local out
	out="$("${ABYSS[@]}" "$@" 2>&1)"
	if grep -qF "$want" <<<"$out"; then
		echo "PASS $name"
		pass=$((pass + 1))
	else
		echo "FAIL $name (want: $want)"
		tail -5 <<<"$out" | sed 's/^/    /'
		fail=$((fail + 1))
	fi
}

runq "version"    "abyss "        -- --version
runq "help"       "/sudoprompt"   -- --help
runq "models"     "faux/faux-1"   -- --models
runq "faux-turn"  "Fake turn 1:"  -- --model faux/faux-1 "hello"
runq "faux-usage" '"schemaVersion":1' -- --model faux/faux-1 --usage "hello"

echo "---- direct smoke: PASS=$pass FAIL=$fail ----"
rm -rf "$SD"
[ "$fail" -eq 0 ]
