# Abyss 변경 기록

이 파일은 **Abyss 고유의 변경만** 기록한다. 상류 Step Code에서 들어온 변경은 루트 [CHANGELOG.md](../CHANGELOG.md)와 [coding-agent CHANGELOG.md](../packages/coding-agent/CHANGELOG.md)에 남아 있으며, 이 파일로 합치거나 옮기지 않는다. 버전 번호와 날짜는 저장소 릴리스 태그와 [package.json](../package.json)의 `version`을 기준으로 한다. 각 항목 뒤의 문서 링크는 현재 동작 계약을 설명하는 절이다.

## Unreleased

## 0.1.5 — 2027-01-02

### Added

- **선택적 쓰기 범위 제한 비활성화 (`--no-write-scope` / `ABYSS_NO_WRITE_SCOPE`)**: 기본 쓰기 범위 제한은 그대로 유지하면서, 명시적으로 `--no-write-scope`(`abyss`, `abyss -i`, `abyss acp`) 또는 `ABYSS_NO_WRITE_SCOPE=1`(`true`, `yes` 포함)을 설정한 경우 `edit`·`write`의 작업 폴더 제한과 `bash`의 `bwrap`/`sandbox-exec` 샌드박스를 비활성화한다. [쓰기 범위와 승인](ARCHITECTURE.md#쓰기-범위와-승인)

## 0.1.4 — 2026-12-26

### Added

- **ACP 네이티브 중간 스티어링 (`_session/steering`)**: `initialize` 응답에 `_meta.steering.supported: true`를 광고하고, 진행 중인 ACP 턴에 `_session/steering` 요청을 `AgentSession` 스티어링 큐로 즉시 주입(`outcome: "injected"`)한다. 유휴·종료·취소 상태에서는 `outcome: "promptRequired"`를 반환해 Orca 데스크톱·안드로이드 리모트에서 작업 중 메시지가 큐에 묶이지 않고 바로 방향을 전환하도록 한다.
- **Orca `v1.4.322` 로컬 패치·서명·Qoder 심 확장**: `integrations/orca/abyss.patch`를 Orca `v1.4.322` 기준으로 리베이스하고 `reapply.py`가 영구 로컬 코드 서명 인증서(`Abyss Orca Local`)를 우선 사용하도록 갱신했다. `abyss`와 `qoder-cn` 모두 ACP `_session/steering` 및 네이티브 `_abyss/predict`(Tab 다음 입력 제안)를 지원하도록 확장했다.

### Fixed

- **ACP `session/cancel` 안정화**: preflight(`agent_start` 이전) 취소 레이스를 막고, 스트리밍·실행 중 취소로 발생한 예외가 `-32603` RPC 오류로 새지 않고 `{ stopReason: "cancelled" }`로 정상 정산되어 후속 `session/prompt`가 `session_busy` 없이 이어지도록 수정했다.
- 상류 Step Code의 TUI 터미널 포커스 보고(DECSET 1004)·Kitty/alt-screen 수정과 `agent-core` 병렬 `stopTurn` 형제 도구 건너뛰기 수정을 포팅했다.

## 0.1.3 — 2026-12-25

### Added

- **Persistent 모드** `abyss --persistent`, `/persistent [on|off|status]`, ACP `persistent` 모드로 목표 완료와 검증까지 지속 수행한다. 24시간 갱신 예산, UTC 단계별 시간 리마인더, 압축 후 복구, 캐시 안정적인 요청 투영을 적용하고 세션을 재시작하지 않고 hot-rebind한다. 대화형 TUI에는 `/persistent` 명령과 인자 자동완성, `∞ Persistent` 푸터 배지, 시작 카드 안내가 추가되고, 채팅 모드에서는 적용하지 않는다.
- OpenGateway 프리셋에 추론 모델 `deepseek/deepseek-v4.1-flash-santa`를 추가했다. 1M 컨텍스트와 128K 출력을 지원하고 자동완성 요청에서만 추론을 꺼 별도 검토 호출에는 적용하지 않는다. [실행과 개인정보](ARCHITECTURE.md#실행과-개인정보)

## 0.1.2 — 2026-12-21

### Fixed

- `abyss --version`, 터미널 시작 화면, ACP 초기화 응답의 `agentInfo.version`이 모두 [제품 버전](../packages/coding-agent/src/step/version.ts)을 표시한다. 별도 지정 없이 실행할 때도 루트 패키지 버전과 일치한다.
- [바이너리 빌드](../scripts/build-binaries.sh)는 기본값으로 루트 패키지 버전을 사용한다. `ABYSS_BUILD_VERSION`에 태그를 지정하면 태그에서 추출한 버전을 실행 파일과 패키지 정보에 함께 전달한다.
- 쓰기 범위 셸 샌드박스 적용 가능 여부를 프로세스당 한 번 실제 샌드박스 실행으로 확인한다. 이미 샌드박스 안이거나 사용자 이름스페이스가 없는 호스트는 명확한 거절 문구로 셸 호출을 중단하며, 명령마다 `sandbox-exec`/`bwrap` 오류 종료 코드만 돌려주지 않는다. 같은 탐지로 관련 테스트를 플랫폼 이름 대신 사용 가능 여부로 건너뛰어 호스트 제한을 제품 실패로 보고하지 않는다. [SDK 쓰기 범위](../packages/coding-agent/docs/sdk.md#workspace-write-scope), [테스트 정책](testing.md#concurrent-resources-and-teardown)
- 쓰기 범위 셸 호출이 쓰기 루트 안에 만드는 `.abyss-tmp-*` 스크래치 폴더를 테스트 입력 스냅숏에서 제외하고 `.gitignore`에 추가했다. 다른 세션이 실행 중이어서 남아 있는 스크래치 폴더가 이 세션의 결과 재사용을 무효화하지 않는다. 정리 단계도 루트 검사보다 먼저 실행해 검사 실패가 임시 폴더 정리를 건너뛰지 않는다. [도구 출력 보관](../packages/coding-agent/docs/tool-output-retention.md#workspace-scoped-sessions)

## 0.1.1 — 2026-12-20

### Added

- **쓰기 범위 지정** `abyss --write-root <폴더>`, `ABYSS_WRITE_ROOT`, ACP `session/new`·`session/load`의 `_meta["abyss/writeRoot"]`로 파일 쓰기와 셸 호출을 세션 작업 폴더 안의 기존 하위 폴더로 좁힌다. 서로 겹치지 않는 폴더, 없는 폴더, 심볼릭 링크는 거절하고 좁힌 범위는 세션에 상대 경로로 기록해 재개 후에도 넓히지 못한다. `/yolo`도 이 범위를 넘지 않는다. 셸은 macOS `sandbox-exec` 또는 Linux `bwrap`으로 제한하며 둘 다 없으면 실행을 거절한다. 읽기·네트워크·외부 프로세스 통신은 막지 않는다. [쓰기 범위와 승인](ARCHITECTURE.md#쓰기-범위와-승인)
- **테스트 결과 재사용** `bash`로 직접 실행한 지원 테스트 명령(Node test, Vitest, pytest, unittest)에 `testOutput`(`summary`/`failures`/`full`)과 `rerun` 인자가 붙는다. 같은 사용자 요청에서 명령·시드·옵션·제한 시간·실행 전후 작업 트리가 같으면 결과를 최대 8개, 120초간 다시 보여 주며 재사용한 결과에는 `reused: true`와 원래 실행 시각이 남는다. 실패 결과는 보기 방식을 명시한 경우에만 재사용하고 취소·시간 초과는 캐시하지 않는다. 실패 실행은 `$ABYSS_HOME/tool-output/<세션별 폴더>/regressions/`에 기록을 남긴다. [테스트 한 번에서 여러 결과 보기](ARCHITECTURE.md#테스트-한-번에서-여러-결과-보기)
- **최종 답변 검증 메모** 답변의 통과 건수·비율·시간 환산이 관측된 도구 결과와 어긋나면 `[검증 메모]`를 표준 오류, 터미널 알림 또는 별도 ACP `agent_message_chunk`로 덧붙인다. 최근 도구 결과 최대 128개와 보고 문구 앞 100,000자만 대조하며, 답변 원문과 `stopReason`, 사용량은 바꾸지 않고 모델을 추가 호출하지 않는다. [보고 수치 확인](ARCHITECTURE.md#보고-수치-확인)
- **무패치 Orca `qoder-cn` 심** [install-qoder-shim.sh](../integrations/orca/install-qoder-shim.sh)가 `~/.local/bin/qoderclicn`에 [심](../integrations/orca/bin/qoderclicn)을 설치해 Orca 내장 `qoder-cn` 슬롯을 패치·재서명 없이 `abyss`로 연결한다. 공식 앱 서명이 그대로라 자동 업데이트가 계속되고, 실제 `qoderclicn`이나 PATH 앞쪽의 다른 바이너리는 `--force` 없이는 덮어쓰지 않는다. 네이티브 `_abyss/predict` 제안과 전용 아이콘은 포함되지 않는다. [무패치(Zero-Patch) Orca 연동](ORCA_INTEGRATION.md#무패치zero-patch-orca-연동--qoder-cn-심shim)
- 패키지 계층에 `workspaceWriteRoot` 기반 파일·셸 쓰기 제한과 실행 기록 관리가 추가됐다(`packages/coding-agent`의 `workspace-writes.ts`, `workspace-execution.ts`, `test-command.ts`). [SDK 쓰기 범위](../packages/coding-agent/docs/sdk.md#workspace-write-scope), [도구 출력 보관](../packages/coding-agent/docs/tool-output-retention.md#workspace-scoped-sessions)

### Changed

- OpenGateway DeepSeek v4.1 Flash 두 프리셋을 `reasoning: true`로 등록해 추론 모델로 다룬다. `disablePredictionThinking`은 자동완성 요청에만 `thinking: { type: "disabled" }`를 붙이고 독립 검토 호출에는 적용하지 않는다. [실행과 개인정보](ARCHITECTURE.md#실행과-개인정보)
- ACP가 `tool_call_update`에서 셸의 종료 실패를 `failed`로 표시하고, 테스트로 식별한 경우에만 `bash`의 `rawOutput`에 실행기·종료 상태·실행 시각·재사용 여부·확인한 시드와 집계를 싣는다. 원문 로그와 로컬 경로는 넣지 않는다. [Phase 7 · 작업 폴더와 검증 결과](ORCA_INTEGRATION.md#phase-7--작업-폴더와-검증-결과)

## 0.1.0 — 2026-12-19

### Added

- **Abyss 하네스 진입점** `abyss` CLI와 ACP v1 stdio host(`abyss acp`)가 같은 [런타임](../apps/cli/src/abyss-runtime.ts), 세션 저장소, 도구 게이트, [사용량 기록기](../apps/cli/src/abyss-usage.ts)를 공유한다. ACP는 `initialize`, `session/new`·`session/load`, `session/prompt`, `session/set_config_option`(`model`과 `mode`), `session/request_permission`, `session/cancel`, `session/close`와 Orca 확장인 `_abyss/predict`를 JSON-RPC 2.0 NDJSON으로 처리한다. [Phase 2 구현과 검증 범위](ORCA_INTEGRATION.md#phase-2-구현과-검증-범위)
- **`/sudoprompt`** 세션을 재시작하지 않고 시스템 프롬프트를 확인·편집·교체·추가·초기화한다. 인라인 편집기(`Ctrl+G`로 `$VISUAL`/`$EDITOR`)와 `/sudoprompt external`, `append`/`replace` 모드, `--sudoprompt <파일>`·`--sudoprompt-mode`·`--sudoprompt-reset`, ACP 공통 적용을 지원하고 `$ABYSS_HOME/sudoprompt.md`에 `0600`으로 저장한다.
- **공급자·모델 피커** `/model`과 `/connect`(`/model add`)로 DeepSeek, OpenAI, Anthropic, OpenRouter, xAI, OpenGateway, 로컬(Ollama/vLLM/LM Studio), 임의 HTTPS 엔드포인트를 연결하고 임의 모델 ID를 직접 입력한다. 키는 마스킹된 전용 창에서 받아 `$ABYSS_HOME/keys/<공급자>.key`에 `0600`으로 저장하며, `providers.json`의 인라인 키는 거부한다. `openai-completions`, `openai-responses`, `anthropic-messages`를 `api` 값으로 고른다.
- **오프라인 기본 실행과 사용량 원장** 선택한 모델이 없으면 오프라인 모의 모델 `faux/faux-1`로 시작하고, 턴·요청(attempt)마다 토큰과 추정 비용을 `--usage`, `--usage --resume <세션 ID>`로 조회한다. 사용량 항목에는 URL, 헤더, 프롬프트, 오류 본문을 남기지 않는다. [사용량과 비용 해석](ARCHITECTURE.md#사용량과-비용-해석)
- **세션 복구와 한국어 화면** 실제 모델 세션에 자동 압축과 제한된 재시도를 적용하고 압축 요청을 `purpose: "compaction"`으로 따로 기록한다. 도구 없는 채팅 모드, 작업 폴더 `AGENTS.md` 로딩, 작업 폴더 `.agents/skills/`의 프로젝트 기술 로딩, 고래 시작 화면, 한국어 안내·승인·사용량 화면, `$ABYSS_HOME/keybindings.json` 단축키 설정을 포함한다. [Phase 6 · 세션 복구와 한국어 화면](ARCHITECTURE.md#phase-6--세션-복구와-한국어-화면)
- **다음 입력 제안** 턴 완료 후 최근 텍스트만 제안 모델에 보내 한 줄 제안을 만들고 편집기에서 `Tab`으로 수락한다. `--predict`, `predictionModel`, `--no-predict`로 제어하고 Orca 네이티브 채팅에서는 `_abyss/predict`로 같은 경로를 쓴다. [실행과 개인정보](ARCHITECTURE.md#실행과-개인정보)
- **Orca 비공식 패치 경로** 선택적 `install-reapply.py`·`reapply.py`로 Orca 1.4.313 앱을 패치·재서명하는 실험적 경로와 검증 스크립트를 함께 제공한다. 무패치 심과 달리 공식 자동 업데이트를 쓰지 못한다. [Phase 5 · Orca 1.4.313 비공식 로컬 패치](ORCA_INTEGRATION.md#phase-5--orca-14313-비공식-로컬-패치)
- **ACP 읽기 전용 자동 승인** `read`, `ls`, `find`, `grep`은 호스트 승인 요청 없이 실행해 응답 없는 세션이 60초 승인 대기로 멈추지 않게 한다. 세션의 로컬 차단 결정이 먼저 적용되고 쓰기·셸·검토 도구와 `count_turns`는 그대로 승인을 요청한다. [코딩 도구와 승인](ARCHITECTURE.md#코딩-도구와-승인)

### Changed

- 워크스페이스 패키지 스코프를 `@step-harness/*`에서 `@abyss/*`로 바꾸고 바이너리 이름을 `abyss`로 통일했다. 릴리스 번들, 설치 스크립트(`install.sh`, `install.ps1`), 프로파일링·스모크 스크립트, 작업공간 레지스트리와 검사 스크립트를 같은 이름과 경로로 맞췄다.
- 기본 시스템 프롬프트 없이도 간결한 엔지니어링 지침을 쓰고, `/sudoprompt`가 지정되면 `append`·`replace` 결과를 CLI 턴·ACP 채팅·독립 검토에 공통으로 반영한다.

### Removed

- `step` 바이너리와 이전 Step CLI 진입점(`apps/cli/src/main.ts`, `args/`, `bootstrap/`, `commands/`, `modes/`, `bun/stepcode.ts`)을 제거하고 `apps/cli/src/abyss.ts`로 대체했다. `step-test.sh`도 함께 제거했다.
- 위 진입점과 배포 검사를 대상으로 하던 테스트 파일 11개, fixture 1개와 `README.zh-CN.md`를 삭제하고, 배포 검사를 Abyss 산출물 기준으로 바꿨다.
