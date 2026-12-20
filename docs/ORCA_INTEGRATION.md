# Abyss Phase 0–7 · Orca 연동 계약

“Orca orchestrates. Abyss executes.” Orca는 workspace 생성·배치·worker dispatch·표시를 소유한다. Abyss는 지정된 작업 디렉터리에서 단일 세션의 모델, 도구 실행, 정책, 기록을 소유한다. 아래 **검증**은 공개 Orca 스냅샷의 구현, **제안**은 Abyss에서 검토할 wire 계약이다. 상류 pin과 비교는 [업스트림 분석](UPSTREAM_ANALYSIS.md)을 참조한다.

| 경계 | 검증된 Orca 계약 | 제안하는 Abyss 동작 |
|---|---|---|
| 등록/시작 | 구조화 agent 정의가 launch spec을 읽는다. OpenCode spec은 command/args, 환경 정리, reactive dialect, 모델 검색, 기록 처리까지 지정한다. 1.x와 2.x의 검색 방식도 다르다. spawn은 launch command/args/cwd를 연결에 전달한다. [src/main/acp/session/acp-structured-agent-definitions.ts:19–45](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/session/acp-structured-agent-definitions.ts#L19-L45) [src/main/acp/launch/acp-launch-registry.ts:97–153](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/launch/acp-launch-registry.ts#L97-L153) [src/main/acp/session/start/acp-structured-spawn.ts:261–281](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/session/start/acp-structured-spawn.ts#L261-L281) | 독립 명령 ID와 `abyss acp` 등록을 Orca 쪽 후속 변경으로 제출한다. 초기에는 전용 vendor dialect와 account-home adapter 없이 최소 등록으로 실험한다. 설치된 명령 가용성, 지원 버전, cwd와 환경 allowlist를 확인한다. |
| transport/initialize | Orca peer는 JSON-RPC 2.0 NDJSON을 쓰고 크기 제한·타임아웃·종료를 처리한다. initialize 결과를 검증해 재사용한다. [src/main/acp/transport/acp-json-rpc-peer.ts:57–101](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/transport/acp-json-rpc-peer.ts#L57-L101) [src/main/acp/transport/acp-json-rpc-peer.ts:124–176](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/transport/acp-json-rpc-peer.ts#L124-L176) [src/main/acp/transport/acp-json-rpc-peer.ts:181–207](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/transport/acp-json-rpc-peer.ts#L181-L207) [src/main/acp/protocol/acp-session-runtime.ts:94–116](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/protocol/acp-session-runtime.ts#L94-L116) | stdout에 프레임만, stderr에 정제 진단만 쓴다. 버전·기능을 협상하고 구현된 capability만 광고한다. malformed 요청은 가능한 경우 표준 JSON-RPC 오류로 종료하고 스트림 오류는 연결 종료로 처리한다. |
| new/load/resume | Orca는 capability와 preference로 new/load/resume을 선택하고 MCP transport를 필터링한다. handshake는 replay lane을 분리하고 복원이 실패하면 명시적 대체 경로와 새 세션을 사용한다. [src/main/acp/protocol/acp-session-setup.ts:120–225](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/protocol/acp-session-setup.ts#L120-L225) [src/main/acp/session/start/acp-structured-handshake.ts:139–235](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/session/start/acp-structured-handshake.ts#L139-L235) | new는 opaque session ID를 발급한다. load는 cwd 범위와 저장본을 검증한 뒤 기록을 재생한다. resume·fork·close는 각각 별도 지원 확인 후 광고한다. 없는 세션, cwd 불일치, 손상, 세션 사용 중을 구별하고 load 내부에서 조용히 새 세션을 생성하지 않는다. |
| prompt/update | Orca는 `session/prompt`의 응답을 검증하며 tool call/update, usage, config 변경을 timeline으로 변환한다. OpenCode dialect에는 별도 compaction/retry 해석이 있다. [src/main/acp/protocol/acp-session-runtime.ts:164–215](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/protocol/acp-session-runtime.ts#L164-L215) [src/main/acp/timeline/acp-session-update.ts:209–244](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/timeline/acp-session-update.ts#L209-L244) [src/main/acp/timeline/acp-session-update.ts:292–306](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/timeline/acp-session-update.ts#L292-L306) [src/main/acp/acp-dialects/opencode-dialect.ts:140–196](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/acp-dialects/opencode-dialect.ts#L140-L196) | 텍스트 delta와 tool call 수명은 표준 notification으로 보낸다. 하나의 prompt에는 최종 응답 하나, terminal notification은 순서대로 먼저 drain한다. thought/원시 출력 공개는 기본 비활성. 중첩 prompt와 custom steering은 첫 버전에서 지원하지 않는다. |
| model | Orca는 `session/set_config_option`과 `session/set_model` 호출 경로를 갖는다. OpenCode 2.x 모델 검색은 session 기반으로 등록돼 있다. [src/main/acp/protocol/acp-session-runtime.ts:242–279](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/protocol/acp-session-runtime.ts#L242-L279) [src/main/acp/launch/acp-launch-registry.ts:131–153](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/launch/acp-launch-registry.ts#L131-L153) | 모델 id는 세션이 발급한 opaque option value. `model` select의 선택지/현재값을 반환하고 세션 idle에서만 변경한다. v1 호환 점검 결과에 따라 legacy 메서드를 추가한다. disposable session이 provider 요청이나 정상 기록을 생성하는지는 fixture로 검증한다. |
| 승인 | Orca는 `session/request_permission`을 처리하며 confirmed full access에서는 `allow_once`를 고르고 다른 경로는 정책/사용자 처리로 내려간다. [src/main/acp/requests/acp-structured-permission-handler.ts:14–55](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/requests/acp-structured-permission-handler.ts#L14-L55) [src/main/acp/requests/acp-structured-permission-handler.ts:95–159](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/requests/acp-structured-permission-handler.ts#L95-L159) | sessionId와 toolCallId에 결합된 옵션 id를 하나 받아 검증한다. 취소·연결 단절·timeout·알 수 없는 선택은 실행 거절. UI 승인도 Abyss의 명시적 로컬 deny를 우회하지 못한다. |
| 취소/오류 | Orca는 `session/cancel` notification을 보내며 peer close에서 transport를 정리한다. OpenCode Rust 참고 구현은 취소된 prompt 응답을 drain하는 경로를 갖는다. [src/main/acp/protocol/acp-session-runtime.ts:217–227](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/protocol/acp-session-runtime.ts#L217-L227) [src/main/acp/transport/acp-json-rpc-peer.ts:181–207](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/transport/acp-json-rpc-peer.ts#L181-L207) [packages/cli-rs/crates/acp/src/turn.rs:156–224](https://github.com/anomalyco/opencode/blob/05e07a5d4b39381908161ffe98508d9622440b8b/packages/cli-rs/crates/acp/src/turn.rs#L156-L224) | 취소는 멱등. 실행·승인·재시도를 abort하고 정리가 완료되면 원 prompt가 cancelled로 settle한다. 연결 단절은 응답 전달 불능 상태로 기록한다. 종료 기한 뒤 외부 작업 효과가 불명확하면 완료로 보고하지 않는다. |

**추론** ACP가 공통 분모다. vendor 이름을 사칭하면 Orca의 OpenCode 전용 launch/account/metadata 처리가 적용될 수 있다. 별도 ID가 필요하고 현재 checkout의 다섯 문서로 호스트 등록을 완료할 수 없다. 대체 경로는 독립 CLI 터미널 실행이며 structured timeline·승인 UX의 동등성은 미검증이다. [src/main/acp/launch/acp-launch-registry.ts:97–153](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/launch/acp-launch-registry.ts#L97-L153) [src/main/acp/session/acp-structured-agent-definitions.ts:19–45](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/session/acp-structured-agent-definitions.ts#L19-L45)

**검증 및 추론** OpenCode가 usage update에 비용을 붙이더라도 Orca의 확인된 context projector는 used/size를 사용한다. 표준 usage 이벤트의 대시보드 전달과 Abyss의 attempt별 비용 전송은 별개다. 처음에는 host에 사용량 창 정보만 기대하고, 청구 대사와 정확도 표시는 [로컬 ledger](ARCHITECTURE.md)에서 검증한다. [packages/cli/src/acp/turn.ts:376–399](https://github.com/anomalyco/opencode/blob/05e07a5d4b39381908161ffe98508d9622440b8b/packages/cli/src/acp/turn.ts#L376-L399) [src/main/acp/timeline/acp-session-update.ts:292–295](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/timeline/acp-session-update.ts#L292-L295) [src/main/acp/timeline/acp-context-usage.ts:163–171](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/timeline/acp-context-usage.ts#L163-L171)

**미검증** 설치된 Orca와 소스 SHA 매핑, 원격/relay/kept 세션에서 Abyss 등록, 프로토콜 버전별 config option 처리, 타임아웃 숫자와 Linux/Windows 동작, 파일 시스템·terminal 위임, endpoint 연결 해제 후 프로세스 트리 청소. 로컬 표준 ACP acceptance를 먼저 통과시키고 각각 별도 호환 표에 기록한다.

## Phase 2 구현과 검증 범위

[CLI 진입점](../apps/cli/src/abyss.ts)에서 `acp`를 단독 인자로 전달한다. 빌드 후 호스트의 실행 파일은 `node`, 인자는 `["/path/to/Step-Code/apps/cli/dist/abyss.js", "acp"]`다. 소스 실행은 저장소 루트에서 `pnpm --silent abyss acp`를 사용한다. 일반 CLI로 문자열 acp를 입력하려면 `-- acp`로 구분한다. [공유 런타임](../apps/cli/src/abyss-runtime.ts)은 두 진입점에서 같은 세션 저장소와 가짜 공급자를 사용한다.

[ACP 어댑터](../apps/cli/src/abyss-acp.ts)는 의존성 추가 없이 ACP v1의 텍스트 처리 범위를 구현한다. UTF-8 JSON-RPC 2.0 프레임 하나를 한 줄에 보내고 stdin을 유지한다. 요청 순서는 다음과 같다.

1. `initialize`에 `protocolVersion: 1`을 보내고 응답 버전과 loadSession, sessionCapabilities.close를 확인한다.
2. `session/new`에 절대 경로 cwd와 빈 mcpServers 배열을 보낸다. 생성 즉시 세션 헤더를 저장한다. 기존 세션은 같은 cwd에 sessionId를 더해 `session/load`로 연다. 기록 재생은 load 응답 전에 종료된다. 모델 선택은 `session/set_config_option`의 configId가 model이고 값이 faux/faux-1인 경우만 가능하다.
3. `session/prompt`에 sessionId와 텍스트 블록 배열 prompt를 전달한다. `session/update`에서 pending 도구를 확인하고 `session/request_permission` 요청 ID에 대응하는 응답을 보낸다. 예를 들어 응답의 result는 `{"outcome":{"outcome":"selected","optionId":"allow"}}`다. deny, 미등록 선택지, 오류, 60초 만료는 실행을 차단한다. 거절 시 failed 도구 상태와 refusal이 돌아온다.
4. 승인 시 in_progress, completed 이후 agent_message_chunk의 content.text를 순서대로 이어 붙인다. 성공 시 원 요청은 end_turn으로 끝난다. 같은 세션의 동시 prompt는 session_busy 오류를 반환한다.
5. `session/cancel`은 ID 없는 알림이다. 진행 중 승인과 실행을 정리하고 원 prompt에 cancelled를 반환한다. `session/close`는 진행 중인 작업을 취소하고 연결에서 해당 세션을 분리한다. 저장된 기록은 다시 load할 수 있다. stdin 종료 시 연결에 속한 실행을 중단한다.

[모의 클라이언트 테스트](../apps/cli/test/abyss-acp.test.ts)는 빌드된 실행 파일을 별도 프로세스로 시작해 재연결, 기록 재생, 도구 승인과 거절, 취소 경합, 지연 응답, 읽기 지연과 EOF를 검사한다. 실제 Orca 등록과 SDK별 상호운용성, 외부 MCP, 이미지, 실모델 사용량은 후속 검증 대상이다. 프로토콜 참고 문서는 [ACP v1 세션 설정](https://agentclientprotocol.com/protocol/v1/session-setup)과 [프롬프트 턴](https://agentclientprotocol.com/protocol/v1/prompt-turn)이다.

## Phase 3 · Orca 로컬 등록 및 재현

**이전 검증 기록** 다음 명령은 Phase 3 당시의 패치 기준이다. 현재 패치에는 아래 Phase 5의 1.4.313 커밋과 절차를 사용한다. 최초 대상은 [Orca main 고정본](https://github.com/stablyai/orca/tree/f742f1e9b514a4af3a4e9df926030a5ddd4520c3)이었다. Step-Code에 이 파일을 두는 것만으로 설치된 Orca가 바뀌지는 않는다. 호스트의 타입, 표시 목록, 실행 레지스트리가 함께 바뀌므로 별도의 쓰기 가능한 Orca 소스 복사본을 사용한다. 기존 참조본과 사용자 프로필은 그대로 둔다.

**재현 절차** macOS에서 두 저장소의 잠긴 의존성이 준비된 상태로 Step-Code 루트에서 실행한다. `ORCA_ROOT`는 위 커밋의 깨끗한 작업 복사본 절대 경로다. 소스에서 호스트를 실행할 때도 프로세스 감독용 네이티브 실행 파일과 worker 번들이 필요하다. 아래 worker 출력은 검증용 복사본에만 만든다.

```sh
set -e
test "$(git -C "$ORCA_ROOT" rev-parse HEAD)" = f742f1e9b514a4af3a4e9df926030a5ddd4520c3
patch="$PWD/integrations/orca/abyss.patch"
git -C "$ORCA_ROOT" apply --check "$patch"
git -C "$ORCA_ROOT" apply "$patch"
pnpm run build:offline
(
  cd "$ORCA_ROOT"
  export ORCA_BACKGROUND_LAUNCH=1
  (cd src/packages/process-host && ../../../node_modules/.bin/tsx --conditions=orca-source scripts/build-dist.mjs)
  node config/scripts/native-build/posix/build-provider-exec.mjs --host-compiler
  worker=src/main/worker-thread-child-process/worker-thread-child-process-entry
  node_modules/.bin/esbuild "$worker.ts" --bundle --platform=node --format=cjs --outfile="$worker.js"
)
node integrations/orca/verify.mjs "$ORCA_ROOT"
```

**실행 계약** 패치로 빌드한 Orca에서 Abyss의 명령을 `"/absolute/path/to/node" "/absolute/path/to/Step-Code/apps/cli/dist/abyss.js"`로 지정한다. 등록된 실행 규칙이 `acp`를 붙인다. PATH에서 실행 가능한 `abyss`가 있다면 기본 명령을 쓸 수 있다. 계정 디렉터리는 `ABYSS_HOME` 또는 `~/.abyss`다. 모델 조회에 한해 `acp --home <절대 임시 경로>`로 저장 위치를 분리한다. 취소나 승인 만료로 응답 대기가 끝나면 Abyss가 `$/cancel_request`와 원래 `requestId`를 보내 호스트의 대기 요청을 철회한다. 일반 CLI의 `--resume`과 ACP의 `session/load`는 같은 작업 디렉터리와 세션 저장소를 사용한다.

**검증** [검증 프로그램](../integrations/orca/verify.mjs)은 임시 HOME과 작업 디렉터리를 만들고 Orca의 실제 등록 조회, 명령 해석, 프로세스 감독, ACP 연결, 모델 목록 판독기와 타임라인 변환기를 사용한다. 승인 선택만 콜백으로 제공한다. 성공 기준은 다음과 같다.

- Abyss의 등록 ID와 ACP 전송, OpenCode와 Codex의 기존 등록 ID를 확인한다. 조회용 세션은 기본 저장소에 남지 않는다. 유일한 모델 `faux/faux-1`을 선택하고 잘못된 모델은 오류 `-32602`로 거부한다.
- 첫 턴에서 도구의 시작·갱신·종료와 여러 텍스트 조각, 최종 응답을 확인한다. 자식 프로세스를 닫고 새 프로세스에서 같은 ID를 로드해 사용자·도구·응답 순서와 두 번째 턴의 카운트를 검사한다.
- 거절 시 도구 실패와 `refusal`, 승인 대기 중 취소 시 호스트의 AbortSignal과 `cancelled`, 출력 중 취소 시 `cancelled`를 확인한다. 이어지는 요청이 성공하고 모든 연결이 종료되어야 한다.

**한계** Phase 3 당시 등록 패치 14개 파일의 재적용 결과와 검증 복사본이 일치했다. 검증 환경은 기존 Orca 의존성 트리를 재사용하고 누락된 세 패키지만 잠금 파일의 무결성 값으로 확인해 격리 복사본에서 보완했다. Electron 화면, 설치 자동 감지, 호스트 전체 재시작 후 UI 복원, 전체 접근 모드의 자동 승인, 다른 에이전트의 실제 실행, 원격 연결은 미검증이다. 승인 UI와 상위 세션 관리자는 이 테스트의 경계 밖이다. 봇과 외부 기록 가져오기는 비활성화했다. 실모델 전환과 실제 과금은 Phase 4 이후 검증한다.

**복구** 동일한 Step-Code 루트에서 `git -C "$ORCA_ROOT" apply -R --check "$patch"`로 충돌 여부를 확인하고 `git -C "$ORCA_ROOT" apply -R "$patch"`로 등록 변경만 되돌린다. 빌드 산출물과 저장된 세션은 이 명령의 대상에 포함되지 않는다.

## Phase 4 · 모델 및 사용량

[프로필 설정](ARCHITECTURE.md#설정과-선택)의 활성 모델을 `configOptions`로 제공한다. Orca 조회용 `acp --home`은 세션 저장 경로만 분리한다. 카탈로그는 원래 계정의 설정을 사용한다. `session/set_config_option`은 모델 변경을 잠금 안에서 저장하며 다음 프로세스에서 `session/load`로 복원한다. 비활성 모델은 오류 `-32602`로 거절한다.

실제 API 어댑터의 완전한 마지막 응답이 있으면 `session/update`의 `usage_update`에 마지막 요청의 전체 토큰 추정치 `used`와 설정된 컨텍스트 크기 `size`를 보낸다. 응답의 `_meta["abyss/usage"]`는 비용을 포함한 턴 단위 확장이다. Orca의 UI 표시 여부는 미검증이다. [호스트 검증](../integrations/orca/verify.mjs)은 루프백 모델 선택 후 자식 프로세스를 재시작하고, 실제 요청 한 건, 컨텍스트 35/8192, 캐시 읽기 10, 미등록 비용 null, 설정 비활성화 이후 요청 차단을 확인한다.

## Phase 5 · Orca 1.4.313 비공식 로컬 패치

**대상** 2026-12-19 KST에 GitHub API로 [v1.4.313](https://github.com/stablyai/orca/tree/be7fd3666532d39bb58b0dc59d0b5c0dd1e39e1e) 태그의 커밋 `be7fd3666532d39bb58b0dc59d0b5c0dd1e39e1e`를 확인하고 소스 아카이브와 검증용 복사본을 분리했다. [비공식 패치](../integrations/orca/abyss.patch)는 이 소스에 적용한다. 최초 소스 검증은 배포 앱을 변경하지 않았고, 아래 로컬 빌드는 설치된 `/Applications/Orca.app`에 직접 적용했다. 공개 저장소로 전송하지 않았다.

**사용** 지금 설치된 Orca에서도 작업 폴더의 일반 터미널에서 Step-Code의 [전용 실행 파일](../integrations/orca/bin/abyss)을 절대 경로로 실행할 수 있다. [모델 선택과 데이터 전송 범위](ARCHITECTURE.md)를 확인한다. 에이전트 목록 등록에는 아래와 같이 별도 Orca 소스에 패치를 적용하고 해당 소스로 앱을 다시 빌드해야 한다. `ORCA_ROOT`는 잠긴 의존성이 준비된 해당 태그의 별도 작업 복사본이다. 다음 명령은 Step-Code 루트 기준이며 PATH 설정은 현재 셸과 자식 프로세스에만 적용된다.

```sh
set -e
test "$(git -C "$ORCA_ROOT" rev-parse HEAD)" = be7fd3666532d39bb58b0dc59d0b5c0dd1e39e1e
patch="$PWD/integrations/orca/abyss.patch"
git -C "$ORCA_ROOT" apply --check "$patch"
git -C "$ORCA_ROOT" apply "$patch"
pnpm --dir apps/cli run build
export PATH="$PWD/integrations/orca/bin:$PATH"
abyss --models
```

- **호스트** [목록 조립](https://github.com/stablyai/orca/blob/be7fd3666532d39bb58b0dc59d0b5c0dd1e39e1e/src/renderer/src/lib/agent-catalog/agent-catalog-entries.ts#L8-L23)과 [ACP 등록](https://github.com/stablyai/orca/blob/be7fd3666532d39bb58b0dc59d0b5c0dd1e39e1e/src/main/acp/launch/acp-launch-registry.ts#L200-L227)에 `abyss`를 추가한다. 터미널은 `abyss -i`, 네이티브 채팅은 `abyss acp`로 실행한다. 터미널은 Abyss 입력기에서, 네이티브 채팅은 아래 Phase 6 패치에서 다음 입력을 제안한다.
- **모드** [ACP 어댑터](../apps/cli/src/abyss-acp.ts)는 `session/set_config_option`의 `mode`에 `agent`와 `chat`을 허용하고 세션에 저장한다. Orca의 `default`와 `plan`을 각각 연결했다. 두 번째 모드는 도구 없는 대화이며 별도의 계획 실행 기능은 없다. 실행 중 변경과 알 수 없는 값은 거절한다.
- **검토** 실제 모델을 선택한 Agent 모드에서 `spawn_subagent`는 승인 후 같은 모델에 독립적인 텍스트 검토를 한 번 요청한다. 작업 설명 최대 12,000자, 최대 2,048 출력 토큰, 90초 제한이다. 도구, 파일·셸 접근, 재위임, 백그라운드 작업은 없다. 상위 작업 취소 신호를 전달한다. [Orca 타임라인](https://github.com/stablyai/orca/blob/be7fd3666532d39bb58b0dc59d0b5c0dd1e39e1e/src/main/acp/timeline/acp-session-update.ts#L238-L250)에 시작과 종료를 전달한다. ACP의 턴 사용량과 별도로 검토 사용량은 로컬 세션에 남는다.
- **지침** [런타임](../apps/cli/src/abyss-runtime.ts)은 기본적으로 간결하고 직접적인 엔지니어링 지침(`defaultResponseGuidance`)을 사용하며, 사용자가 `/sudoprompt` 또는 `$ABYSS_HOME/sudoprompt.md`로 지정한 커스텀 시스템 프롬프트(`append` 또는 `replace`)를 턴·채팅·검토 요청에 공통으로 반영한다.
- **검증** Phase 3의 worker 준비 후 [검증 프로그램](../integrations/orca/verify.mjs)을 실행한다. 1.4.313 소스와 기존 의존성으로 Node 및 웹 타입 검사, 번들된 렌더러 목록의 단일 항목과 SVG, 실제 헤드리스 ACP 연결, 재개, 승인, 취소, 모의 게이트웨이와 검토 작업 상태를 검사했다. 완전한 Electron 앱 빌드, 실제 메뉴 클릭, 원격 호스트, 실계정 요청은 미검증이다. 복구는 같은 패치 파일로 위 Phase 3의 역적용 절차를 따른다.

### 비공식 macOS 로컬 빌드

1.4.313에서 위 패치를 적용한 Electron main·preload·renderer와 공유 모듈을 빌드했다. 같은 커밋의 배포 앱 복사본에 로컬 빌드 결과를 패키징하고 별도로 로컬 서명했다. 기존 앱을 종료한 뒤 동일한 프로필을 사용하도록 로컬 빌드를 연다. 두 빌드를 동시에 같은 프로필에 연결하지 않는다. 공식 빌드로 돌아가려면 로컬 빌드를 종료하고 원래 앱을 연다.

임시 프로필로 로컬 앱을 실행해 `agent installed --json`이 `abyss`를 반환하는 것을 확인했다. 실제 사용자 프로필의 메뉴 클릭과 실계정 전송은 검증하지 않았다. 로컬 서명에서는 터미널 호스트가 앱의 자식 프로세스로 실행될 수 있다. 테스트 시작 중 GitHub PR 새로고침 핸들러와 창 리스너 경고도 관찰했다. 정식 배포나 자동 업데이트 호환성을 보장하지 않는다.

### 자동 재패치

[재적용 작업](../integrations/orca/reapply.py)은 `com.abyss.orca-reapply` 사용자 LaunchAgent가 로드 시와 120초마다 실행한다. [설치 프로그램](../integrations/orca/install-reapply.py)은 Homebrew Python(`/opt/homebrew/bin/python3`)으로 plist를 만들고 `launchctl bootstrap gui/<uid>`로 등록한다. 해제는 `--uninstall`이다. 실행 데이터는 `~/Library/Application Support/AbyssOrca`에 두며 `node_modules`와 `typescript`는 빌드 캐시로 미리 준비해야 한다. 일반적인 변경에는 소스 아카이브·빌드 결과·공식 앱 백업·로그가 같은 디렉터리에 쌓인다.

1. `/Applications/Orca.app`이 심볼릭 링크가 아닌지 확인하고 `Info.plist`의 `app.asar` 무결성 해시를 읽는다. `installed` 파일과 같으면 종료한다. 현재 패치본 해시를 초기 상태로 기록하므로 이미 패치된 앱은 다시 빌드하지 않는다.
2. 앱이 Orca 공식 서명(`com.stablyai.orca`, 팀 `6CX3WHS9HZ`)인지 검증하고 `out/package.json`의 커밋·버전을 읽는다. 해당 커밋의 GitHub 소스 아카이브를 받아 tar의 커밋 주석과 버전을 확인한 뒤 [패치](../integrations/orca/abyss.patch)를 적용하고, 캐시 의존성으로 Electron Vite 번들을 빌드한다. [재패키징](../integrations/orca/repackage.cjs)은 공식 앱 사본의 `app.asar`에 main·preload·renderer와 패치된 shared 모듈을 반영하고 `ElectronAsarIntegrity` 해시를 갱신한다.
3. 결과 앱을 임시 서명한 뒤 격리 프로필에서 `orca serve --no-pairing`을 헤드리스로 띄우고 번들 CLI의 `agent installed --json`이 `abyss`를 반환하는지 검사한다. Orca가 실행 중이면 준비된 사본을 보관하고 종료를 기다린다. 설치 직전에 공식 앱 서명·해시와 미실행 상태를 다시 확인하고, 공식 앱을 백업한 뒤 `Contents` 디렉터리를 원자적으로 맞바꾼다. 사후 검증 실패 시 되돌린다.
4. 패치 적용 충돌, 빌드 실패, 검증 실패는 공식 앱을 건드리지 않고 `reapply.log`에 남긴다. 같은 해시는 1시간 뒤 다시 시도한다. 상류가 바뀌어 패치가 맞지 않거나 의존성이 달라지면 로그를 보고 `abyss.patch`와 캐시 의존성을 갱신해야 한다.

**검증** 공식 1.4.313 앱 사본에서 소스 캐시로 전체 빌드, 서명, 격리 `orca serve` 탐지, 원자적 교체, 공식 백업 검증을 통과했다. 실제 다음 버전 자동 업데이트는 아직 발생하지 않았고, 로컬 애드혹 서명 앱은 macOS 자동 업데이트의 서명 검증에서 거절될 수 있다. 그 경우 공식 설치본을 수동으로 갱신해도 Orca 종료 후 작업이 새 해시를 감지한다. 이전 공식 앱은 `backups.noindex/<해시>/Orca.app`에 있다. 수동 복구 전에는 `install-reapply.py --uninstall`로 작업을 먼저 멈춘다.

## Phase 6 · 연결 시 주의 사항

[ACP 어댑터](../apps/cli/src/abyss-acp.ts)는 클라이언트가 제안한 최고 버전과 서버의 최고 버전 1 중 낮은 값을 응답한다. 양의 안전한 정수만 허용한다. [모의 클라이언트](../apps/cli/test/abyss-acp.test.ts)에서 버전 2 제안에 1을 응답하고 0, 소수, 문자열은 거절하는지 확인한다.

도구의 전체 인자는 승인 요청, 실행 알림, 세션 재생의 `rawInput`에 포함된다. 파일 본문과 셸 명령도 호스트에 전달될 수 있다. 사용량 기록에서 원문을 제외하는 규칙과 구분해야 한다. 신뢰하는 호스트에만 연결하고 표준 입출력 전체를 진단 로그로 남기지 않는다. 대화형 터미널의 반복 승인은 ACP에 적용되지 않는다. 대신 ACP는 `read`, `ls`, `find`, `grep`을 승인 요청 없이 실행해 호스트가 응답하지 않는 세션이 60초 승인 대기로 멈추지 않게 하고, 쓰기·셸·검토 도구만 `session/request_permission`으로 남긴다. 로컬 차단 결정이 승인보다 먼저 적용되므로 이 생략은 쓰기 범위를 넓히지 않는다. 모델 선택과 권한 옵션의 표시 이름은 한국어이며 기계가 사용하는 ID는 유지한다.

### 네이티브 채팅의 다음 입력 제안

[패치](../integrations/orca/abyss.patch)는 Orca 1.4.313의 [구독 신호](https://github.com/stablyai/orca/blob/be7fd3666532d39bb58b0dc59d0b5c0dd1e39e1e/src/main/native-chat/agent-session-wire/publication/subscribers/agent-session-prompt-suggestion-delivery.ts#L35-L54)와 [입력기](https://github.com/stablyai/orca/blob/be7fd3666532d39bb58b0dc59d0b5c0dd1e39e1e/src/renderer/src/components/native-chat/composer/editor/native-chat-prompt-suggestion-accept.ts#L6-L38)를 연결한다. 설정에서 입력 제안을 켜고 Abyss 대화에서 실모델을 선택한다. 제안이 보이면 빈 입력란에서 Tab이나 오른쪽 화살표로 채운다. 전송은 별도다. 한글 조합 중이거나 초안이 있으면 수락하지 않는다.

- 구독자가 있고 대기 중인 턴이 없을 때 Orca가 공급자 세션 ID로 `_abyss/predict` 요청을 보낸다. 표준 ACP 필수 메서드가 아니다. [어댑터](../apps/cli/src/abyss-acp.ts)는 성공한 현재 턴당 최대 한 번 `{ id, text }` 또는 `null`을 반환한다. 기록만 불러온 경우와 모의 모델에서는 생성하지 않는다.
- [제안 모델과 전송 범위](ARCHITECTURE.md#실행과-개인정보)는 터미널과 같다. 사용자 정의 프로필은 `predictionModel`을 설정해야 한다. 수락하지 않아도 별도 모델 호출에 요금이 발생할 수 있다. 새 요청·설정 변경·재연결·닫기·취소 시 진행 중인 생성을 중단한다. 구독 해제 시 늦은 결과를 버리며 이미 시작한 호출에는 비용이 발생할 수 있다. 생성 제한은 4.5초, 호스트 대기는 6초다. 미지원이나 실패 시 완료된 답변은 유지한다.
- [입력기 검증](../integrations/orca/verify-suggestions.mjs)은 패치를 적용하고 의존성이 준비된 소스에서 `node integrations/orca/verify-suggestions.mjs "$ORCA_ROOT"`로 실행한다. 모의 연결을 사용하며 [ACP 회귀 테스트](../apps/cli/test/abyss-acp.test.ts)는 별도 프로세스와 로컬 모의 서버를 쓴다. 설치된 앱에서 사용하려면 Orca 패치와 Abyss 실행 파일 양쪽에 변경이 반영돼야 한다. 기존 앱의 해시가 그대로라면 자동 재패치가 실행되지 않는다.

## Phase 7 · 작업 폴더와 검증 결과

[Abyss 어댑터](../apps/cli/src/abyss-acp.ts)는 `session/new`와 `session/load`의 `params._meta["abyss/writeRoot"]`를 선택적으로 받는다. 예를 들어 `"_meta": {"abyss/writeRoot":"src"}`는 세션 작업 폴더 안의 기존 `src`로 쓰기를 제한한다. 생략하면 [기존 제한](ARCHITECTURE.md#쓰기-범위와-승인)을 따른다. 경로가 잘못되거나 기존 범위와 겹치지 않으면 `-32602`로 거절한다. 호스트가 메타데이터를 보내지 않아도 `abyss acp --write-root src` 또는 `ABYSS_WRITE_ROOT`로 지정할 수 있다. Orca가 과제 문구에서 이 설정을 자동으로 만들지는 않는다.

실시간 이벤트와 재생 모두 `tool_call_update`에서 셸 종료 실패를 `failed`로 표시한다. 테스트를 식별한 경우에만 `bash`의 `rawOutput`에 실행기, 종료 상태·코드, 실행 시각, 재사용 여부, 확인한 시드와 집계를 보낸다. 원문 로그와 로컬 경로는 추가하지 않는다. 기존 `rawInput`에는 실행 인자가 포함된다. 재사용된 결과는 이전 실행의 상태를 보여 주며 새 실행 횟수에 더하지 않는다. 별도 권한을 부여하지도 않는다.

최종 응답의 수치가 관측값과 충돌하면 `[검증 메모]`를 별도 `agent_message_chunk`로 보낸다. 기존 답변, `stopReason`, 사용량에는 영향을 주지 않는다. [모의 ACP 클라이언트](../apps/cli/test/abyss-acp.test.ts)는 범위가 다른 세션 재개 거절, 실패한 명령의 요약과 메모 재생을 확인한다. 설치된 Orca의 표시 방식은 검증 범위에 포함하지 않는다.

## 무패치(Zero-Patch) Orca 연동 · `qoder-cn` 심(Shim)

Orca의 플러그인 명세에서 `contributes.agentHarnesses`가 아직 예약 상태로 닫혀 있기 때문에, `Orca.app`을 직접 패치·재서명하지 않고 공식 자동 업데이트를 그대로 유지하면서 Abyss를 붙이려는 사용자를 위해 [qoderclicn 심](../integrations/orca/bin/qoderclicn)과 [설치 스크립트](../integrations/orca/install-qoder-shim.sh)를 제공한다.

- **대상**: 실제 Qoder CLI China(`qoderclicn`)를 사용하지 않는 macOS / Linux 사용자.
- **설치**: [install-qoder-shim.sh](../integrations/orca/install-qoder-shim.sh)는 기본값으로 `~/.local/bin/qoderclicn`에 심을 배치하고 실행 권한을 준다. `--bin-dir <dir>` 또는 `ABYSS_SHIM_DIR`로 위치를 바꿀 수 있고, `abyss`가 PATH에 없으면 경고만 하고 계속 진행한다.
- **동작**: Orca 내장 `qoder-cn` 슬롯은 최소 버전 게이트와 특수 방언이 없는 표준 ACP 슬롯이며, [심](../integrations/orca/bin/qoderclicn)은 첫 번째 실행 인자로 분기한다. 사용할 실행 파일은 `ABYSS_BIN`, PATH의 `abyss`, 심과 같은 폴더의 `abyss` 순으로 찾고 Node는 `NODE_BIN`과 PATH에서 찾는다. 어느 쪽이든 없으면 코드 127로 끝난다.
  - `qoderclicn --acp` → `abyss acp`. Orca가 넘기는 `--home`과 `--write-root` 값만 전달하고 `--append-system-prompt-file`, `--model`, `-m`, `--permission-mode`는 버린다. `~/.abyss` 설정·모델·`/sudoprompt`는 그대로 유지한다.
  - `qoderclicn --list-models` → `abyss --models`의 JSON을 Node로 읽어 모델 ID를 한 줄에 하나씩 출력한다. 실제 모델이 하나라도 있으면 `faux/faux-1`을 빼고 기본 모델을 먼저 쓴다.
  - `qoderclicn --version` → `abyss --version`
  - `qoderclicn` (TUI 탭) → 인자가 없으면 `abyss -i`. 인자가 있으면 `-m/--model`, `-r/--resume`, `-i`, `-p/--print`, `-y/--yolo`와 `--dangerously-skip-permissions`를 대응하는 Abyss 인자로 옮기고 `--append-system-prompt-file`, `-c/--continue`는 버린 뒤 실행한다. `-p`로 실행한 호출은 대화형으로 바꾸지 않는다.
- **안전 장치**: 설치 스크립트와 심은 `abyss-orca-qoder-shim` 마커로 자기가 만든 파일인지 확인한다. 실제 Qoder CLI가 있는 경로나 PATH 앞쪽의 다른 `qoderclicn`은 `--force` 없이는 덮어쓰지 않고, `--uninstall`도 Abyss 심이 아니면 거부한다(`--force`로만 강제).
- **제약**: Orca UI에서는 `Qoder CLI China` 이름으로 표시되며, 앱 패치 전용 기능인 네이티브 `_abyss/predict` 인라인 제안과 `Abyss` 전용 아이콘은 포함되지 않는다. 쓰기 범위 메타데이터도 자동으로 전달되지 않으므로, 범위를 좁히려면 `ABYSS_WRITE_ROOT`를 설정하거나 실행 인자에 `--write-root`를 넣는다. [ACP 어댑터](../apps/cli/src/abyss-acp.ts)는 `read`, `ls`, `find`, `grep`을 승인 요청 없이 실행하고 쓰기·셸 도구만 Orca에 묻는다. 실제 Orca 앱에서 이 심이 호출되는지는 설치 환경의 PATH에 달려 있으며 자동 검증 범위 밖이다.
