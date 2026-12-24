# Abyss

![Abyss terminal preview](apps/cli/assets/abyss/terminal-preview.png)

**A transparent, BYO-model, BYO-system-prompt terminal coding harness with `/sudoprompt`, OpenCode-style provider management, and ACP v1 support.**

> **Security & Intended Use / 보안 및 사용 주의사항**
>
> Abyss is an open agent harness built for software engineering, authorized security research, and prompt-engineering experimentation. You have full control over both the model endpoint and the active system prompt via `/sudoprompt`.
>
> **Use responsibly and in accordance with your own conscience, applicable laws, and your model provider's Terms of Service.** Only run offensive or intrusive security testing against systems you own or have explicit written authorization to test. The authors and contributors assume no liability for misuse.
>
> 본 하네스는 소프트웨어 엔지니어링, 인가된 보안 연구 및 프롬프트 실험을 위해 만들어졌습니다. `/sudoprompt`를 통해 모델 엔드포인트와 시스템 프롬프트를 사용자가 직접 제어할 수 있습니다. **관련 법령, API 공급자 약관, 그리고 본인의 양심과 책임 하에 사용해 주세요.** 인가받지 않은 대상에 대한 공격·침투 테스트에 사용하지 마세요.

---

## Key Features

- **`/sudoprompt` — Live, Pluggable System Prompt Control**
  - Inspect, edit, replace, append, or reset the agent's system prompt at any time without restarting your session.
  - Opens an inline multi-line editor pre-filled with the default template (`Ctrl+G` launches `$VISUAL`/`$EDITOR`), or jump straight to your external editor via `/sudoprompt external`.
  - Supports both **`append`** (add instructions on top of Abyss's coding harness prompt) and **`replace`** (override the base system prompt directly).
  - Persists privately in `$ABYSS_HOME/sudoprompt.md` (`0600`) and works identically across interactive TUI, one-shot CLI (`--sudoprompt <file>`), and ACP (`abyss acp`).
- **Persistent Mode (`--persistent`, `/persistent`, ACP `persistent` mode)**
  - Keeps working toward a completed, verified result across turns and compactions with a renewable 24-hour budget, UTC step-clock reminders, and a cache-stable context projection.
  - Toggle it from the TUI with `/persistent [on|off|status]` (footer `∞ Persistent` badge, autocomplete, and welcome card included); the session hot-rebinds without restarting.
- **OpenCode-Style Provider & Model Picker (`/model`, `/connect`)**
  - Connect **DeepSeek**, **OpenAI**, **Anthropic**, **OpenRouter**, **xAI**, **OpenGateway**, or any **Local (Ollama / vLLM / LM Studio)** / **Custom HTTPS endpoint** right from the TUI—no hand-editing JSON required.
  - Type arbitrary model IDs directly on any connected provider (`✎ 모델 ID 직접 입력…`).
  - Supports `openai-completions`, `openai-responses`, and `anthropic-messages` API dialects.
- **Zero-Telemetry, Offline-by-Default Execution**
  - Starts cleanly on the offline faux provider (`faux/faux-1`) until you explicitly choose a model.
  - Enforces HTTPS outside loopback, blocks HTTP redirects (`redirect: "error"`), protects key files with `0700`/`0600` + `O_NOFOLLOW`, and excludes raw prompts/headers from usage ledgers.
- **Fail-Closed Tool Permissions & Usage Ledger**
  - Read-only workspace tools (`read`, `ls`, `find`, `grep`) run without friction in the TUI and over ACP — the ACP host approves them itself so an unattended Orca session never stalls on the 60-second permission timeout. `write`, `edit`, `bash`, and `spawn_subagent` require explicit approval in `Ask` mode (with optional 10-minute scoped file-grant repeats), a `session/request_permission` round trip on ACP, or `Shift+Tab` / `/yolo` after explicit risk acknowledgment.
  - **Write-root scoping**: `abyss --write-root <dir>`, `ABYSS_WRITE_ROOT`, or ACP `_meta["abyss/writeRoot"]` narrows file writes and shell calls to one existing folder inside the workspace. Writes are confined with `sandbox-exec` on macOS and `bwrap` on Linux; the launcher is probed with a real confined run, and a shell call is refused with an explicit message when this host cannot apply it (for example inside an existing sandbox); `/yolo` does not widen the root.
  - Tracks per-attempt token usage and estimated USD cost (`--usage`, `--usage --resume <session-id>`).
- **Evidence-Aware Runs**
  - `bash` test commands take a `testOutput` (`summary` / `failures` / `full`) field, so one run can be re-read instead of repeated; a result is reused only while command, seed, options, limits, and pre-run workspace state still match. `"rerun": true` forces a fresh run, and a reused result keeps its original run time plus `reused: true`.
  - Supported runners (Node test, Vitest, pytest, unittest) report runner, exit status, seed, and pass counts in `bash` `rawOutput`; failed runs keep a regression record under `$ABYSS_HOME/tool-output/<session>/regressions/`.
  - When a final answer's numbers contradict the observed tool results, Abyss appends a `[검증 메모]` note over stderr, a terminal notice, or a separate ACP `agent_message_chunk`. The answer itself, its `stopReason`, and the usage report are never rewritten, and no extra model call is made.
- **Workspace-Local Guidance Without Global Leakage**
  - Coding modes (real model, CLI and ACP Agent mode) read only the workspace root `AGENTS.md` and skills discovered under `<workspace>/.agents/skills/`. `AGENTS.md` must be a regular file read without following symlinks, and `.agents` / `.agents/skills` must be real directories. Global `~/.agents/skills`, parent folders, installed packages, and startup hooks stay out of the prompt.
  - Chat mode, prompt suggestions, and the review tool load neither file.
- **ACP v1 Stdio Host (`abyss acp`)**
  - Exposes the same session runtime, tool gate, and `/sudoprompt` configuration over JSON-RPC 2.0 NDJSON for ACP-compatible hosts.

---

## Requirements & Platform Support

- **OS**: macOS / Linux (POSIX). API key storage (`~/.abyss/keys/*.key`) enforces POSIX `0700`/`0600` permissions and `O_NOFOLLOW` symlink checks, and stores keys **unencrypted on disk** under `$ABYSS_HOME` (default: `~/.abyss`).
- **Runtime**: Node.js `>= 22.19.0` and `pnpm@9.15.9`.

## Build & Run from Source

```bash
git clone https://github.com/GPLaider/Abyss.git
cd Abyss
pnpm install --ignore-scripts
pnpm run build:offline
pnpm abyss -i
```

Or run the built CLI directly:

```bash
node apps/cli/dist/abyss.js -i
node apps/cli/dist/abyss.js --help
node apps/cli/dist/abyss.js --version
```

The CLI, welcome screen, and ACP `agentInfo.version` share the Abyss product version. Local builds default to the [root package version](package.json). The [binary build script](scripts/build-binaries.sh) accepts a release tag through `ABYSS_BUILD_VERSION`.

---

## Quick Usage

### Interactive TUI

```bash
pnpm abyss -i
```

| Command / Shortcut | Action |
| --- | --- |
| `/sudoprompt` | Open the SudoPrompt menu (edit inline / `$EDITOR`, switch `append` ↔ `replace`, preview, reset) |
| `/sudoprompt edit` / `external` / `replace` / `append` / `show` / `reset` | Run SudoPrompt actions directly |
| `/model` | Switch between any connected provider/model or offline `faux/faux-1` |
| `/connect` (or `/model add`) | Connect a preset provider (API key masked, saved `0600`) or add a local/custom endpoint |
| `/ask` / `/yolo` / `Shift+Tab` | Toggle between explicit approval (`Ask`) and auto-approve (`YOLO`) |
| `Tab` | Accept next-turn prompt suggestion (disable with `--no-predict`) |
| `Enter` | Send message (or steer the active run) |
| `Esc` | Interrupt the active turn |
| `/session` / `/hotkeys` / `/help` / `/exit` | Session info, keybindings, help, exit |

### One-Shot & Headless CLI

```bash
# Offline smoke test
pnpm --silent abyss --model faux/faux-1 "hello"

# Run with a custom system prompt file (replace or append)
pnpm --silent abyss --model deepseek/deepseek-chat --sudoprompt ./my-prompt.md --sudoprompt-mode replace "Audit src/auth.ts"

# Confine file writes and shell calls to one existing folder of the workspace
pnpm --silent abyss --model deepseek/deepseek-chat --write-root src "Add the missing boundary test"

# Print per-turn usage JSON to stderr, or inspect saved session usage
pnpm --silent abyss --model faux/faux-1 --usage "hello"
pnpm --silent abyss --usage --resume <session-id>

# Inspect configured models / refresh remote discovery
pnpm --silent abyss --models
pnpm --silent abyss --models --refresh deepseek

# Reset saved SudoPrompt back to default
pnpm --silent abyss --sudoprompt-reset
```

### ACP Stdio Server

```bash
node apps/cli/dist/abyss.js acp
```

---

## Custom Provider Configuration (`~/.abyss/providers.json`)

You can configure providers interactively via `/connect` or manage `$ABYSS_HOME/providers.json` directly:

```json
{
  "profiles": [
    {
      "id": "ollama",
      "enabled": true,
      "api": "openai-completions",
      "baseUrl": "http://127.0.0.1:11434/v1",
      "models": [
        {
          "id": "qwen2.5-coder:32b",
          "contextWindow": 131072,
          "maxTokens": 8192
        }
      ]
    }
  ]
}
```

- Remote endpoints must use `https://` and reference an environment variable ending in `_API_KEY` (inline secrets in `providers.json` are rejected).
- Loopback endpoints (`localhost`, `127.0.0.1`, `[::1]`) may use keyless `http://`.

---

## Orca Integration (`integrations/orca/`)

Orca does not yet expose an external `contributes.agentHarnesses` plugin API, so Abyss provides two integration paths:

### Option A: Zero-Patch Shim (Recommended — macOS & Linux, Preserves Official Auto-Updates)

If you do **not** use Qoder CLI China, you can bind Orca's built-in `qoder-cn` (`qoderclicn`) vanilla ACP slot directly to `abyss` without touching `Orca.app`:

```bash
./integrations/orca/install-qoder-shim.sh
```

- Keeps official signed Orca intact so **automatic updates work normally**.
- In Orca's `+ New Tab` picker, select **Qoder CLI China** — it runs `abyss acp` for native chat, `abyss --models` for model discovery, and `abyss -i` for terminal tabs (all using your `~/.abyss` keys, default model, and `/sudoprompt`).
- The shim resolves the binary from `ABYSS_BIN`, then `abyss` on `PATH`, then an `abyss` next to the shim (`NODE_BIN` overrides Node), passes Orca's `--home` / `--write-root` through to `abyss acp`, and translates the TUI tab's `-m`, `-r`, `-p`, and `-y` flags. `--bin-dir <dir>` or `ABYSS_SHIM_DIR` moves the install target.
- Refuses to overwrite an existing real `qoderclicn` binary, or another `qoderclicn` earlier on `PATH`, unless `--force` is passed. Remove anytime with `./integrations/orca/install-qoder-shim.sh --uninstall`.
- Orca's write-root metadata is not sent automatically; set `ABYSS_WRITE_ROOT` or pass `--write-root` to narrow writes.

### Option B: Unofficial Native App Patch (Experimental — macOS Apple Silicon Only)

> [!WARNING]
> **Unofficial & Experimental (macOS Apple Silicon only).**
>
> [`integrations/orca/abyss.patch`](integrations/orca/abyss.patch), [`repackage.cjs`](integrations/orca/repackage.cjs), and [`install-reapply.py`](integrations/orca/install-reapply.py) / [`reapply.py`](integrations/orca/reapply.py) register a dedicated `Abyss` entry directly inside `/Applications/Orca.app` via ad-hoc re-signing. Because modifying `/Applications/Orca.app` breaks official auto-updates and requires re-patching on Orca releases, prefer **Option A** unless you specifically need the native `Abyss` label/icon and inline prompt suggestions. Use at your own risk; see [`docs/ORCA_INTEGRATION.md`](docs/ORCA_INTEGRATION.md) for details.

---

## Documentation

- [Abyss Changelog](docs/abyss-changelog.md) — changes unique to this fork; upstream Step Code history stays in [CHANGELOG.md](CHANGELOG.md)
- [Architecture & Runtime Contracts](docs/ARCHITECTURE.md)
- [ACP & Unofficial Orca Integration Notes](docs/ORCA_INTEGRATION.md)
- [Development Guide](docs/development.md)
- [Testing Policy](docs/testing.md)

## License & Attribution

Released under the **MIT License**; see [LICENSE](LICENSE).

Abyss is a fork derived from [Step Code](https://github.com/stepfun-ai/Step-Code) (MIT, Copyright (c) 2025 Mario Zechner / Copyright (c) 2026 Step Code). All upstream copyright and permission notices are preserved in [LICENSE](LICENSE).
