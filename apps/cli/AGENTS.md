# apps/cli

Inherits the [root rules](../../AGENTS.md). This package is `@abyss/cli`; it owns the Abyss process entry, the ACP stdio host, and the interactive UI.

## Responsibilities and entry points

- [Abyss](../../docs/ARCHITECTURE.md) is the sole CLI entry point (`src/abyss.ts` and `src/abyss-acp.ts`) with a shared runtime, multi-provider catalog, `/sudoprompt` system prompt manager (`src/abyss-sudoprompt.ts`), and local usage reports. Keep catalog reads offline and register only the selected model. Environment flags expose candidates only. Without an explicit or saved selection, use `faux/faux-1` and skip prediction. Share prediction selection between the terminal and the optional ACP extension in `src/abyss-prediction.ts`. Load only workspace-local `AGENTS.md` and `.agents/skills/` in coding modes; global, parent, package, and startup-hook resources stay unloaded (`src/abyss-runtime.ts`). Narrow file and shell writes from `--write-root`, `ABYSS_WRITE_ROOT`, and ACP `_meta["abyss/writeRoot"]` to the smallest valid folder (`src/abyss-approval.ts`). Run `test/abyss*.test.ts` against the built CLI using isolated homes and loopback fixtures.
- Settle Abyss interactive accounting on `agent_settled`. Track compaction separately and keep scoped grants in memory. Exercise recovery with `test/abyss-recovery.test.ts` and system prompt controls with `test/abyss-sudoprompt.test.ts`. Keep Abyss user-facing labels in Korean and preserve protocol identifiers.
- Keep the OpenCode-style model/provider picker (`src/abyss-picker.ts`) backed by verified presets (`src/abyss-presets.ts`) and validated `providers.json` entries (`src/abyss-profiles.ts`). Use the masked dialog for keys, with no secrets in commands, model lists or transcripts. Test changes with `test/abyss-picker.test.ts` and intercepted requests.
- Keep Abyss coding tools behind the existing tool-call gate. CLI approval is local to one process. ACP asks the host for every tool except the read-only inspection set (`read`, `ls`, `find`, `grep`), which runs without a permission request so unattended sessions do not stall; a local block decision still applies first. Chat mode exposes no tools. Test writes only in temporary workspaces.
- Share InteractiveMode and StepEditor for Abyss's interactive surface. Keep Abyss approval state, shortcut overrides, `/sudoprompt` controls, prediction callbacks and the whale welcome scoped to Abyss. The Abyss editor in `src/ui/abyss-chat.ts` accepts suggestions into the draft only. Keep prediction requests tool-free, abortable and separate from session turns. Exercise the OpenGateway bridge with a temporary HOME, synthetic key and intercepted transport only.
- `src/ui/`: interactive terminal host, runtime, and view; also read the [UI rules](src/ui/AGENTS.md).
- `src/version.ts`, `assets/`: host version and terminal visual assets. `src/shared/`: brand art (whale frames, palette, banner) that both the entry and the view may import; anything else shared with UI belongs here rather than under `src/abyss-*.ts`, which the UI must not import.

## Boundaries and invariants

- argv, TTY detection, process exit, signals, and stdout/stderr routing belong here. Agent Loop, session persistence, permission policies, and provider adapters belong in lower layers.
- Inject UI capabilities into coding-agent through hooks; `packages/**` must not import CLI.
- Non-UI code enters UI only through `#ui` / `#ui/index` or an equivalent public entry point, never deep UI internals. Use `#*` aliases only within this app.
- Keep JSON, RPC, and SDK stdio stdout limited to protocol output. Send diagnostics through the prescribed stderr / diagnostic channel; do not mix in startup banners.
- Keep startup waits specific to interactive, print, and RPC modes, especially background MCP connection in interactive mode versus waiting for the initial catalog in non-interactive modes.
- Use existing build identity and version resolution. Do not add independent version constants or infer product tags from package versions.

## Validation and documentation

- Run root `pnpm run check:layer-direction` and `pnpm run check:ui-layer`.
- Run `pnpm exec vitest --run test/package-command-paths.test.ts` here; select further regressions from `test/` for mode or startup changes.
- For manual TUI checks, run the built binary with isolated resources: a temporary `HOME` and `ABYSS_HOME`, plus `--model faux/faux-1` to stay offline. `./test.sh` only isolates the automated suite, not a manual run. Validate built artifacts with the actual built binary.
- Update [configuration](../../docs/step-configuration.md), the [rendering pipeline](../../docs/tui-rendering-pipeline.md), or coding-agent mode documentation as applicable.
