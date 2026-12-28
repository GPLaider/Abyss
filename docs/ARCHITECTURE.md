# Abyss Phase 0–7 · 독립 실행 하니스 설계와 구현

앞부분은 Phase 0의 **제안**이다. 뒤쪽 절에서 Phase 4부터 7까지의 구현과 검증 범위를 구분한다. 확인한 현행 동작과 pin은 [업스트림 분석](UPSTREAM_ANALYSIS.md), 소비자 계약은 [Orca 연동](ORCA_INTEGRATION.md)에 있다.

## 구성과 소유권

- `abyss`는 독립 CLI, `abyss acp`는 동일 실행 경로를 사용하는 stdio host 후보이다. CLI/ACP host → session runtime → 기존 Agent Loop → tool/provider 순서로 호출한다. ACP adapter는 session 저장소에 직접 쓰지 않는다. Step print/JSON/RPC와 기존 제공 기능은 계속 검증한다. [apps/cli/src/main.ts:881–942](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/apps/cli/src/main.ts#L881-L942) [packages/agent-core/src/agent-loop.ts:197–333](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/agent-core/src/agent-loop.ts#L197-L333)
- 모델의 공개 참조는 `providerProfileId/modelId`, 전송 계약은 명시적인 dialect와 capability set이다. Provider 설정에는 base URL, auth reference, discovery 모드, model allowlist, context limit, 호환 옵션과 단가 버전을 둔다. CLI override > 프로젝트의 신뢰된 설정 > 사용자 설정 > 내장값 순서를 후보로 삼는다. 프로젝트 설정은 허용된 endpoint나 정책을 암묵적으로 확대할 수 없다. Step 공급자 로그인, usage host, endpoint 정책, 앱 trace 정책은 필요한 profile/host에서만 mount한다. [packages/providers/src/provider/registry.ts:13–30](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/providers/src/provider/registry.ts#L13-L30) [packages/coding-agent/src/core/model-runtime.ts:199–228](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/src/core/model-runtime.ts#L199-L228) [apps/cli/src/bootstrap/extensions.ts:43–75](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/apps/cli/src/bootstrap/extensions.ts#L43-L75)
- discovery는 static manifest가 기본이며 원격 요청은 profile 활성화 및 사용자의 explicit refresh에 한정한다. stale catalog는 timestamp와 마지막 오류를 보존한다. 저장된 모델이 비활성이면 후보를 보여 주고 명시적 선택 전 prompt를 거절한다. provider 변경 시 thinking/tool/image capability를 재검증하며 기존 대화의 provider 전용 reasoning 데이터는 호환 프로젝션에서 다룬다. [packages/coding-agent/src/core/model-runtime.ts:395–425](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/src/core/model-runtime.ts#L395-L425) [packages/coding-agent/src/core/model-resolver.ts:623–689](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/src/core/model-resolver.ts#L623-L689)
- Orca는 worktree, worker, 스케줄, 목표와 작업 간 메시지를 담당한다. 독립 CLI는 기존 루프에 도구를 연결하되, Abyss host 조합에서 Step cron/goal/subagent orchestration 등록은 하지 않는다. upstream Step 실행에서 해당 기능을 삭제하거나 기본값을 바꾸지 않는다. [apps/cli/src/bootstrap/extensions.ts:43–75](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/apps/cli/src/bootstrap/extensions.ts#L43-L75)

## 세션의 상태와 실패

| 전이 | 제안 계약 |
|---|---|
| opening → idle | workspace의 canonical cwd와 ID를 연결한다. 로드 중 replay stream은 live와 구별한다. 디스크 write 소유자는 session runtime 하나이며 동시 reopen은 락이나 명시적 busy로 처리한다. 재개가 현재 실행 재개를 암시하지 않도록 마지막 durable boundary를 표시한다. |
| idle → running | prompt마다 run ID, 모델 호출마다 attempt ID를 할당한다. 한 세션에 활성 prompt 하나. 승인 상태는 같은 run의 하위 상태로 관리한다. 동시 변경 명령은 busy를 반환하고 다음 prompt에서 모델 변경을 적용한다. |
| running → stopping → idle | run과 도구에 abort를 전달하고 승인/timeout/retry를 정리한다. 세대 번호로 늦은 이벤트를 격리하고 마지막 이벤트를 drain한 다음 단 하나의 terminal 결과를 보낸다. 강제 종료로 도구 side effect가 불명확하면 `interrupted_unknown_effect`를 기록한다. |
| running → failed → idle | auth/config/permission을 자동 재시도하지 않는다. transient/rate-limit만 제한된 횟수와 deadline 내에서 backoff한다. side effect 전의 모델 네트워크 재시도와 도구 실행 재시도를 구별한다. 중단된 tool call은 자동 재실행하지 않는다. |
| disconnected → reopen | 보낸 응답과 기록의 commit 여부를 같은 것으로 취급하지 않는다. 새 프로세스에서 durable session ID로 load하고 마지막 cursor를 확인한다. 재전송의 exactly-once는 추후 idempotency 계약이 검증된 경우에만 광고한다. |

관련 코드는 abort와 retry 제어, transcript 복원, 도구 실행 전 차단을 제공한다. crash-safe cursor와 attempt ID는 구체적 seam의 공개 여부부터 확인한다. [packages/coding-agent/src/core/agent-session.ts:3312–3333](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/src/core/agent-session.ts#L3312-L3333) [packages/coding-agent/src/core/agent-session.ts:4824–4877](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/src/core/agent-session.ts#L4824-L4877) [packages/coding-agent/src/core/session-manager.ts:512–569](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/src/core/session-manager.ts#L512-L569) [packages/agent-core/src/agent-loop.ts:775–815](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/agent-core/src/agent-loop.ts#L775-L815)

## 권한, 이벤트와 비용

- 권한의 단일 집행점은 tool 실행 직전이다. 로컬 정책은 allow/deny/ask를 반환하며 ask는 terminal 또는 ACP에 위임한다. 요청은 세션·run·tool·정규화된 작업 범위와 TTL에 묶는다. 단절·취소는 pending 승인을 끝내고, intent가 바뀐 호출에는 새 승인이 필요하다. 사용량 JSON과 진단 로그에 헤더, 자격 증명, 명령 전문, 요청·응답 본문을 싣지 않는다. ACP 승인·실행·재생 프레임은 도구 인자 원문을 포함한다. [packages/coding-agent/src/core/agent-session.ts:788–825](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/src/core/agent-session.ts#L788-L825) [packages/coding-agent/src/step/permissions.ts:411–503](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/src/step/permissions.ts#L411-L503) [src/main/acp/requests/acp-structured-permission-handler.ts:14–55](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/requests/acp-structured-permission-handler.ts#L14-L55)
- 로컬 관찰 이벤트에는 schemaVersion, sessionId, generation, runId, attemptId, seq, monotonic duration, timestamp와 type을 둔다. `run.started/settled`, model attempt started/finished, tool lifecycle, approval lifecycle, retry 및 compaction, usage snapshot을 진단 대상에 둔다. replay는 별도 origin이며 live 합산에 넣지 않는다. 느린 소비자에서는 명시적으로 delta를 합치되 terminal/approval/tool final을 잃으면 오류로 처리한다. 원격 전송은 별도 결정으로 남긴다. 기존 event envelope의 live/record/telemetry 구분과 RPC backpressure를 재사용 후보로 본다. [packages/contracts/src/wire/events.ts:14–34](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/contracts/src/wire/events.ts#L14-L34) [packages/coding-agent/src/modes/rpc/rpc-mode.ts:343–368](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/src/modes/rpc/rpc-mode.ts#L343-L368)
- usage ledger key는 session/run/attempt/source다. raw 값은 파싱에 필요한 정제 숫자만 남기고 uncached input, output, reasoning, cache read/write, TTL, total 필드마다 provenance를 둔다. 상태는 reported/estimated/missing/partial, 비용은 provider-reported/catalog-estimate/unknown으로 구분한다. 출력에 reasoning이 이미 포함된 경우 다시 더하지 않는다. snapshot 이벤트는 동일 attempt 레코드를 갱신하고 합산하지 않는다. terminal usage 미수신·retry·compaction·cancel도 별도 레코드로 남긴다. 단가 currency/버전/티어와 usage timestamp를 보존하고 계산값을 청구 금액으로 표시하지 않는다. [packages/providers/src/api/openai-completions.ts:1518–1555](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/providers/src/api/openai-completions.ts#L1518-L1555) [packages/providers/src/api/anthropic-messages.ts:702–731](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/providers/src/api/anthropic-messages.ts#L702-L731) [packages/core/src/session/usage.ts:29–96](https://github.com/anomalyco/opencode/blob/05e07a5d4b39381908161ffe98508d9622440b8b/packages/core/src/session/usage.ts#L29-L96)
- context used/window, prompt 한 턴, 전체 세션, 외부 계정 청구 범위를 UI 레이블과 스키마에서 구별한다. cache write TTL은 현재 cache의 만료 시간으로 사용하지 않는다. 가격표 미등록은 unknown, 실제 0은 명시적 근거가 있는 경우에만 표시한다. usage를 모르는 gateway에서도 coding 실행은 가능하되 unknown이 전파된다. [packages/core/src/session/usage.ts:9–51](https://github.com/anomalyco/opencode/blob/05e07a5d4b39381908161ffe98508d9622440b8b/packages/core/src/session/usage.ts#L9-L51) [packages/coding-agent/src/core/agent-session.ts:5271–5357](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/src/core/agent-session.ts#L5271-L5357)

## 구현을 여는 조건

확장/provider registry, 기존 세션과 host adapter부터 사용한다. 공개 API가 승인 settle, 취소 drain, replay 경계, 단일 attempt usage와 같은 필수 계약을 제공하지 않는 경우 fixture로 발현시킨 뒤 작은 transport-neutral API를 제안한다. core 변경이 그 이상이라면 개발을 멈추고 별도 검토한다. [결정 기록](DECISIONS.md)과 [로드맵](ROADMAP.md)을 기준으로 승인한다.

## Phase 4 · 실제 구현과 운용

[CLI](../apps/cli/src/abyss.ts)와 [ACP](../apps/cli/src/abyss-acp.ts)는 같은 [카탈로그](../apps/cli/src/abyss-catalog.ts), [런타임](../apps/cli/src/abyss-runtime.ts), [사용량 기록기](../apps/cli/src/abyss-usage.ts)를 사용한다. 이 절은 위 설계 중 구현한 범위를 설명한다.

### 설정과 선택

사용자 정의 프로필은 `$ABYSS_HOME/providers.json`에서 읽는다. 기본 디렉터리는 `~/.abyss`다. 파일이 없어도 로컬 키나 환경 설정에 따라 실모델이 목록에 표시될 수 있다. 모델을 선택한 적이 없는 새 세션의 기본값은 오프라인 모의 모델 `faux/faux-1`이다. 저장소 안의 설정과 Step 로그인은 가져오지 않는다. 다음은 **동작 설명용 가상 주소와 단가**를 사용한 예시다. 실제 사용 시 공급자가 지원하는 주소, 모델명, 한도, 가격표를 확인한 후 해당 항목만 활성화한다.

```json
{
  "profiles": [
    {
      "id": "gateway",
      "enabled": false,
      "api": "openai-completions",
      "baseUrl": "https://example.invalid/v1",
      "keyEnv": "GATEWAY_API_KEY",
      "discovery": "static",
      "models": [
        {
          "id": "chat/one",
          "contextWindow": 32000,
          "maxTokens": 1024,
          "reasoning": false,
          "usdPerMillion": {
            "version": "fixture",
            "input": 2,
            "output": 4,
            "cacheRead": 1,
            "cacheWrite": 3,
            "cacheWrite1h": 5
          }
        }
      ]
    }
  ]
}
```

프로필 ID와 모델 ID 사이의 첫 슬래시만 구분자다. `faux`는 예약 ID다. 프로필 ID 중복, 같은 프로필 안의 모델 ID 중복, 알 수 없는 속성, 인라인 키, 잘못된 한도는 설정 오류다. HTTPS 주소와 `_API_KEY`로 끝나는 환경 변수 이름을 지정한다. 변수 값은 사용자가 해당 프로필을 선택해 실행하거나 명시적으로 조회할 때 필요하다. 루프백에서는 키 없는 서버도 허용하며 SDK 요청에는 고정된 가상 키를 사용한다. HTTP는 키 없는 루프백에 한정한다. 사용자 정보, 쿼리, 프래그먼트가 포함된 주소를 거부한다.

| 로컬 스트림 검증에 사용한 프로필 | api | baseUrl에 이어 붙는 실행 경로 | 원격 목록 경로 |
|---|---|---|---|
| DeepSeek, StepFun, GLM, Qwen, MiniMax, 일반 호환 게이트웨이 | `openai-completions` | `/chat/completions` | `/models` |
| OpenAI | `openai-responses` | `/responses` | `/models` |
| Anthropic | `anthropic-messages` | `/v1/messages` | `/v1/models` |

이 표는 [테스트 서버](../apps/cli/test/abyss-providers.test.ts)의 계약이다. 공급자별 실제 상품, 지역, 지원 옵션과 인증 방식은 미검증이다. 이름은 자유롭게 정하며 실행 어댑터는 `api`로 고른다. Phase 4에서는 텍스트와 읽기 전용 `count_turns` 도구를 지원했다. Phase 5의 도구 구성은 아래와 같다.

```sh
pnpm --silent abyss --models
pnpm --silent abyss --model faux/faux-1 --usage "hello"
pnpm --silent abyss --usage --resume "$SESSION_ID"
```

- 목록은 설정과 로컬 스냅숏만 사용한다. 기본값인 `static`은 활성 프로필의 명시된 모델을 모두 표시한다. `remote`는 사용자가 `pnpm --silent abyss --refresh gateway`를 실행한 뒤 서버의 `data[].id`와 허용 목록의 교집합만 표시한다. 조회 전에는 해당 프로필의 후보가 없다. 한 번에 한 프로필을 조회하고 10초 후 중단한다. 페이지가 더 있다고 표시한 응답은 부분 목록으로 덮어쓰지 않는다.
- 스냅숏은 프로필 ID, API, 주소, 환경 변수 이름의 해시별로 `catalog/` 아래에 저장한다. 임시 파일을 원자적으로 교체하며 병렬 갱신에서는 마지막 쓰기가 남는다. 전송·파싱 실패 시 이전 목록과 갱신 시각을 유지하고 `failedAt`을 기록한다. 별도 만료 시간은 없다. 같은 변수의 계정을 바꾸면 다시 조회한다.
- CLI에서는 `--model` → 재개 세션의 모델 → `quick-model.json`에 저장한 빠른 선택 → `faux/faux-1` 순으로 선택한다. 이미 선택한 ID가 비활성이면 자동 대체하지 않는다. 새 모델을 지정해 재개할 수 있다. 재개 시 기존 대화가 선택한 서버로 전달될 수 있으므로 신뢰하는 주소만 사용한다. 이번 턴에 선택한 모델 하나만 Step의 ModelRuntime에 등록한다.
- ACP는 연결 시 후보를 고정한다. 기존 선택은 다음 요청 직전에 설정과 다시 대조하며 변경·비활성화 시 실행을 거부한다. 새 목록은 다시 연결해 받는다. 요청 중인 턴은 `session/cancel`로 중지한다. [Orca 연동 방법](ORCA_INTEGRATION.md)을 참고한다.

### 사용량과 비용 해석

`--usage`와 프롬프트를 함께 주면 응답은 stdout, 세션 ID와 마지막 줄의 턴 JSON은 stderr로 출력한다. 프롬프트 없이 `--usage --resume`으로 현재 브랜치에 기록된 턴의 합계를 stdout으로 조회한다. 이 조회는 모델을 실행하지 않는다. 과거 기록이 없는 턴과 강제 종료로 쓰지 못한 턴은 집계 범위 밖이다. 세션 파일의 `abyss.usage.v1` 사용자 정의 항목에 기록하며 대화 컨텍스트에 삽입하지 않는다. 원래 세션 파일에는 대화와 도구 결과가 남는다.

- 한 턴의 `runId` 아래 모델 요청마다 `attemptId`를 발급한다. [Step 요청 관찰자](../packages/coding-agent/src/core/model-request-observer.ts)의 종료 콜백으로만 합산한다. 도구 전후 요청은 각각 세고 중간 스냅숏과 재생은 제외한다. Phase 6에서는 세션이 재시도와 압축을 담당한다. 공급자 SDK 자체의 재시도는 끈다. `httpResponses`는 실제 응답 상태 코드 순서다. 별도 청구 건수로 해석하지 않는다. 시간은 밀리초 단위이며 URL, 헤더, 프롬프트, 오류 본문은 사용량 항목에 저장하지 않는다.
- `input + output + cacheRead + cacheWrite`가 총 토큰이다. 추론 토큰은 출력에, 1시간 쓰기는 전체 쓰기에 이미 포함된다. [Chat Completions](../packages/providers/src/api/openai-completions.ts), [Responses](../packages/providers/src/api/openai-responses-shared.ts), [Messages](../packages/providers/src/api/anthropic-messages.ts)에서 정규화된 값을 사용한다. 어댑터가 일부 미보고 필드를 0으로 바꾸므로 개별 캐시 수치가 0이어도 실제 미사용을 보장하지 않는다. 추론 0과 미보고는 함께 null로 표시한다. [가짜 공급자](../packages/providers/src/providers/faux.ts)의 추정 입력과 쓰기 중복은 Abyss 보고서에서 제거하고 `estimated`로 구분한다.
- 전체 0은 `missing`, 불일치·음수는 `invalid`, 실패·중단 또는 한쪽 토큰이 없는 수치는 `partial`로 처리한다. 불완전한 턴의 합계는 null이며 세션의 `observed`에는 관측 가능한 부분합이 남는다. 중단 전에 이미 완료된 요청의 관측값은 유지한다.
- 단가는 백만 토큰당 USD다. 예시에서 입력 70, 출력 10, 읽기 20, 쓰기 10이면 110토큰에 추정 0.000230 USD다. 쓰기 중 4개가 1시간이면 0.000238 USD다. 단가 누락, 확인된 1시간 쓰기의 별도 단가 누락, 불완전한 사용량은 비용을 null로 둔다. 가격표 버전과 `catalog-estimate`를 남긴다. 공급자 청구액, 모델 별칭의 실제 라우팅, 구간별 할인·세금·계정 사용량은 추정하지 않는다.

## Phase 5 · 대화형 CLI와 다음 입력 제안

### 실행과 개인정보

Step-Code 루트에서 빌드한 뒤 아래 명령 중 하나를 선택한다. [일반 진입점](../apps/cli/src/abyss.ts)은 별도 설정이 없으면 오프라인으로 실행한다. [전용 실행 파일](../integrations/orca/bin/abyss)은 실행할 때 `ABYSS_OPENGATEWAY=1`을 설정한다. 셸에서 전역으로 내보낸 값도 일반 CLI가 상속한다. 이 값은 모델 후보를 추가하며 새 세션에서 자동 선택하지 않는다. `ABYSS_HOME`은 셸 환경이나 OpenCode 키 경로를 격리하지 않는다. 이전 빌드에서는 이 변수만으로 실모델이 기본 선택될 수 있다. 오프라인 확인에는 `pnpm --silent abyss --model faux/faux-1 "hello"`를 쓴다. 대화형 확인에는 `-i --no-predict`도 지정한다.

```sh
pnpm --dir apps/cli run build
node apps/cli/dist/abyss.js -i
./integrations/orca/bin/abyss --models
./integrations/orca/bin/abyss -i
./integrations/orca/bin/abyss -i --no-predict --resume "$SESSION_ID"
```

- [카탈로그](../apps/cli/src/abyss-catalog.ts)는 OpenCode의 OpenGateway 프로필에 맞춘 정적 프리셋이다. `https://apis.opengateway.ai/v1`에서 OpenAI Chat Completions 형식을 사용한다. 연결 프리셋에서 `opengateway/deepseek/deepseek-v4.1-flash-eco`를 선택하면 제안은 `opengateway/deepseek/deepseek-v4.1-flash-ultrafast`가 기본이다. `opengateway/amazon/ergo-1.0-ultrafast`도 선택할 수 있다. DeepSeek v4.1 Flash 두 모델은 [프리셋](../apps/cli/src/abyss-presets.ts)에 `reasoning: true`로 등록해 추론 모델로 다룬다. 어댑터는 이 모델들에 별도 thinking 형식을 보내지 않고 자동완성 요청에만 `disablePredictionThinking`으로 `thinking: { type: "disabled" }`를 붙인다. 독립 검토 호출에는 이 설정을 적용하지 않는다. `amazon/ergo-1.0-ultrafast`에는 추론 설정이 없다. 목록과 한도는 OpenCode 설정에서 확인한 값이며 서버 가용성이나 실제 요금은 미검증이다. 이후 모델 변경은 자동 동기화되지 않는다.
- 인증 시 `~/.config/opencode/opengateway.key`를 참조한다. 로컬 사용자가 소유하고 그룹·기타 권한이 없는 일반 파일만 허용한다. 파일 자체가 심볼릭 링크이면 거부한다. 키를 Abyss 설정에 복사하지 않는다. 목록 조회에는 키가 필요 없다. 전송 시 리디렉션을 차단한다. 이 파일 연결은 POSIX용이다.
- `providers.json`의 예전 `defaultModel`은 호환을 위해 문법만 검증하며 선택에는 사용하지 않는다. 새 세션에 실모델을 쓰려면 `--model`, 대화형 `/model` 또는 ACP 모델 선택을 사용한다. `/model`로 저장한 선택은 이후 새 세션에도 적용되며 추가 비용이 발생할 수 있다. 모의 모델에서는 예측 모델을 지정해도 제안 요청을 보내지 않는다. 재개 시 저장된 모델이 기본 설정보다 우선한다. 제안은 `--predict profile/id`, `predictionModel`, 프리셋 순이다. `--no-predict`로 제안만 끈다. 별도 Chat Completions 모델에서 비추론 요청이 필요하면 모델 설정에 `"disablePredictionThinking": true`를 지정한다.
- [공통 입력 제안](../apps/cli/src/abyss-prediction.ts)은 CLI와 [Orca 채팅](ORCA_INTEGRATION.md#네이티브-채팅의-다음-입력-제안)에서 턴 완료 후 사용자와 어시스턴트의 최근 텍스트 최대 네 건을 각각 끝에서 800 UTF-16 코드 단위까지 제안 모델에 전달한다. 도구 결과와 추론 블록은 제외한다. 대화에 포함된 민감한 텍스트는 전달될 수 있다. 다른 공급자를 지정하면 그 공급자에게도 전송된다. 제안 요청은 도구 없이 최대 80 출력 토큰, 타임아웃 4.5초다. 실서비스 지연 시간은 측정하지 않았다.
- [입력기](../apps/cli/src/ui/abyss-chat.ts)는 한 줄 제안을 빈 입력란에만 표시한다. Tab은 편집 버퍼에 넣고 Enter가 전송한다. 직접 입력이나 Esc는 제안을 무효화한다. 실행 중 Esc는 현재 턴을 취소하고 대기 메시지를 편집기로 돌린다. Ctrl+C는 입력을 지우고 두 번 누르면 종료한다. 빈 입력란의 Ctrl+D 또는 `/exit`로도 종료한다. 세션 잠금은 대화 중 유지하며 종료 전에 진행 중인 작업을 정리한다. 한 번 실행하는 CLI와 ACP에는 자동 제안 요청이 없다.
- [사용량](../apps/cli/src/abyss-usage.ts)은 `purpose`로 일반 턴, 제안, 검토, 압축을 구분한다. `--usage --resume`의 합계에는 보조 호출도 포함한다. `recordedTurns`는 일반 턴만 세고 `auxiliary`는 종류별 요청 수, 확인한 토큰 합, 토큰 합이 불명인 요청 수를 표시한다. OpenGateway 단가는 미지정이므로 비용은 null이다. [회귀 테스트](../apps/cli/test/abyss-interactive.test.ts)는 임시 키와 모의 전송으로 인증 헤더, 요청 형식, 사용량과 제안 비저장을 검사한다.

### 코딩 도구와 승인

[실행 구성](../apps/cli/src/abyss-runtime.ts)은 일반 모델의 CLI와 ACP Agent 모드에 `read`, `ls`, `find`, `grep`, `edit`, `write`, `bash`와 독립 검토 도구 `spawn_subagent`를 연결한다. `count_turns`는 오프라인 모의 모델에서만 사용한다. ACP Chat 모드에는 도구가 없다. 모든 모드에서 기존 세션과 Agent Loop를 재사용한다.

- 대화형 CLI의 기본값은 Ask다. `read`, `ls`, `find`, `grep`은 추가 확인 없이 실행한다. 쓰기·셸·독립 검토는 승인창에서 확인한다. 기본 선택은 거절이며 Esc로도 거절한다. 파일 작업의 반복 허용 범위는 아래와 같다. Esc는 진행 중인 턴을 취소한다. 비대화형 실행은 승인이 필요한 도구를 기본 거절한다.
- `abyss --yolo` 또는 대화형 `/yolo`의 확인창에서 승인하면 이후 도구 호출의 사용자 확인을 생략한다. Phase 7부터는 이 모드에서도 [쓰기 범위](#쓰기-범위와-승인)를 지킨다. 도구 출력은 모델에 전달될 수 있다. `/ask`로 다시 확인하도록 바꾸며 세션을 재개해도 YOLO는 자동 복원되지 않는다. `/session`은 세션 ID, `/help`는 조작법을 표시한다.
- ACP에서는 Orca가 도구 이름과 인자를 받아 승인 여부를 결정한다. 다만 `read`, `ls`, `find`, `grep`은 [어댑터](../apps/cli/src/abyss-acp.ts)의 자체 승인 목록에 있어 `session/request_permission` 없이 실행한다. 사람이 없는 세션이 60초 승인 대기로 멈추지 않게 하기 위해서다. 세션의 로컬 차단 결정은 그 앞에서 그대로 적용되고, 쓰기·셸·검토 도구와 모의 모델에만 붙는 `count_turns`는 지금처럼 승인을 요청한다. CLI 전용 명령을 ACP 텍스트로 보내도 정책은 바뀌지 않는다. 검토 도구는 별도 셸 권한이 없는 텍스트 요청이다. [모의 제공자 회귀 테스트](../apps/cli/test/abyss-providers.test.ts)는 임시 폴더에서 기본 쓰기 거절과 명시적 YOLO의 생성·편집·읽기·셸 실행을 확인한다. [모의 ACP 클라이언트](../apps/cli/test/abyss-acp.test.ts)는 읽기 도구가 승인 요청 없이 완료되고 쓰기 도구는 승인을 요구하는지 확인한다.


### 대화형 화면과 단축키

[공용 UI](../apps/cli/src/ui/interactive-mode.ts)는 두 진입점의 입력 처리·도구 출력·대기열·세션 탐색을 담당한다. Abyss는 [고래 시작 화면](../apps/cli/src/ui/view/chrome/abyss-welcome.ts)과 [입력 확장](../apps/cli/src/ui/abyss-chat.ts)을 주입한다. Step 전용 로그인·확장 명령과 자동 설치는 시작하지 않는다. Abyss의 `/model` 메뉴는 아래 세 공급자의 DeepSeek 모델을 표시한다. 이미지 전송 가능 여부는 모델 입력 형식에 따른다.

| 기본 입력 | 동작 |
| --- | --- |
| Enter | 대기 중에는 전송하고 실행 중에는 다음 처리 시점에 반영할 지시를 넣는다. |
| Alt+Q | macOS와 Linux에서 현재 작업을 마친 뒤 처리할 메시지를 예약한다. 기존 지정이나 키 충돌이 있으면 덮어쓰지 않는다. |
| ↑ 또는 Alt+↑ | macOS에서 대기 메시지를 편집기로 회수한다. |
| Shift+Tab | 대기 중 Ask와 YOLO를 전환한다. YOLO 진입은 확인하며 세션을 바꾸면 Ask로 돌아간다. |
| Tab | 빈 편집기에 보이는 다음 입력 제안을 채운다. 경로·명령 완성 목록이 열려 있으면 해당 목록이 우선한다. |
| `/hotkeys` | 실제 키 배정을 표시한다. 사용자 설정은 `$ABYSS_HOME/keybindings.json`에 둔다. |

ACP 동시 요청과 파일 잠금 충돌은 `-32603 session_busy`로 응답한다. 저장소 권한·용량 부족과 알려진 네트워크 오류는 분류된 문구를 사용한다. 원격 응답 본문이나 예외 전문은 전달하지 않는다.

### DeepSeek 빠른 연결

[모델 메뉴](../apps/cli/src/abyss-picker.ts)에서 `/model`로 현재 모델과 연결된 목록을 확인한다. `/model add`에서 공급자와 모델을 고른 뒤 마스킹된 전용 창에 키를 입력한다. 명령줄이나 채팅 본문에 키를 넣지 않는다. Esc로 취소할 수 있다. 연결된 모델은 `/model deepseek/deepseek-flash`처럼 전체 ID로도 선택할 수 있다.

| 공급자 | API 기본 주소 | 제공하는 기본 모델 ID |
| --- | --- | --- |
| [DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/) | `https://api.deepseek.com` | `deepseek-flash`, `deepseek-v4-pro` |
| [OpenRouter](https://openrouter.ai/deepseek) | `https://openrouter.ai/api/v1` | `deepseek/deepseek-v4.1-flash-1214`, `deepseek/deepseek-v4-pro` |
| OpenGateway | `https://apis.opengateway.ai/v1` | `deepseek/deepseek-v4.1-flash-eco`, `deepseek/deepseek-v4.1-flash-ultrafast` |

- [카탈로그](../apps/cli/src/abyss-catalog.ts)의 기본 허용 목록이다. 등록 과정에서 네트워크 요청을 보내지 않아 실제 인증과 모델 사용 가능 여부는 첫 요청에서 확인된다. 프리셋의 토큰 한도는 클라이언트 설정값이며 가격표가 없으면 비용은 미상이다. CLI의 기존 사용자 프로필과 ACP 목록은 별도로 유지한다.
- macOS에서 키는 `$ABYSS_HOME/keys/<공급자>.key`에 **암호화하지 않고** 저장한다. 디렉터리 권한은 0700, 파일은 0600이다. 기본 루트는 `~/.abyss`다. 기존 OpenCode 키 파일은 수정하지 않는다. OpenGateway 전용 키가 있으면 이를 우선한다. `providers.json`에 같은 ID가 있으면 해당 설정을 유지하고 메뉴에서 키를 덮어쓰지 않는다.
- 대기 중 선택하면 대화와 잠금은 유지하고 런타임을 교체한다. 새 기본값은 `quick-model.json`에 모델 참조만 저장한다. 다음 요청부터 선택한 공급자에게 기존 대화 맥락이 전달될 수 있다. 명시적인 제안 모델이 없으면 빠른 연결의 DeepSeek·OpenRouter는 선택한 모델로, OpenGateway는 연결 프리셋의 제안 모델로 Tab 제안을 요청한다. 제안에도 요금이 발생할 수 있으며 `--no-predict`로 끌 수 있다.
- [회귀 테스트](../apps/cli/test/abyss-picker.test.ts)는 임시 홈과 모의 응답으로 키 마스킹, 취소, 공급자별 요청 주소, 대화 유지, 재개 및 기본값 저장을 확인한다.

## Phase 6 · 세션 복구와 한국어 화면

### 실행과 기록

- [실행 구성](../apps/cli/src/abyss-runtime.ts)은 설정된 모델에 기존 세션의 자동 압축과 재시도를 적용한다. 모의 모델은 예외다. 압축 여유분은 맥락 한도의 20%를 올림한 값과 16,384 중 작은 값이다. 최근 기록 유지 목표는 한도의 25%를 올림한 값과 20,000 중 작은 값이다. 한 번에 너무 큰 입력이나 요약 요청 자체의 실패까지 복구된다는 보장은 없다.
- 일시적 오류는 최대 두 번, 요청 한도 오류는 별도로 한 번 재시도한다. 일반 재시도의 첫 대기는 1초다. 세션의 기존 오류 분류와 취소 처리를 사용한다. 제안과 독립 검토에는 추가 재시도가 없다. 재시도와 요약도 과금될 수 있다.
- 대화형 사용량은 `agent_settled`에서 확정한다. 한 턴의 재시도는 같은 기록에 포함한다. 압축은 모델 요청이 발생한 경우에만 `purpose: "compaction"`으로 따로 기록한다. 단일 턴 보고서와 ACP 턴 결과에는 보조 요청을 더하지 않는다. `--usage --resume` 합계는 보조 요청까지 포함하며 `auxiliary.compaction`에서 따로 확인할 수 있다. 1시간 캐시 쓰기 수량은 요청 완료 관찰자에서 직접 읽는다. 미보고 값은 0으로 추정하지 않는다.
- 새 대화형 세션은 저장한 파일에 잠금을 잡고 같은 관리자를 사용한다. 비대화형 재개 시 명시한 `--model`도 초기화 성공 직후 세션에 기록한다. 이후 실패하거나 취소하더라도 이 선택은 남는다. 전역 기본 모델은 바꾸지 않는다.
- 실제 모델의 코딩 모드에서는 세션 작업 폴더 바로 아래 일반 파일인 `AGENTS.md`만 자동으로 읽는다. 상위·하위 폴더, 심볼릭 링크와 전역 지침은 제외한다. 64 KiB를 넘으면 오류를 표시한다. 이 파일은 모델에 전달되므로 비밀 정보를 담지 않는다. 도구 없는 채팅, 자동완성, 독립 검토는 이 파일을 자동으로 읽지 않는다.
- 같은 조건에서 작업 폴더의 `.agents/skills/` 아래 기술 문서만 프로젝트 기술로 읽는다. `.agents`와 `.agents/skills`가 심볼릭 링크가 아닌 실제 디렉터리여야 한다. 전역 `~/.agents/skills`, 상위 폴더, 설치된 패키지와 프로젝트 시작 훅은 이 호스트에 로드하지 않는다. 기술 이름과 설명은 시스템 프롬프트 목록에 들어가고 본문은 모델이 필요할 때 읽는다. [모의 모델 검사](../apps/cli/test/abyss-recovery.test.ts)는 작업 폴더 기술만 보이고 전역 기술과 채팅 모드에는 보이지 않는지 확인한다.

### 모델과 승인

- [프로필 검증](../apps/cli/src/abyss-profiles.ts), [기본 목록](../apps/cli/src/abyss-presets.ts), [키 파일](../apps/cli/src/abyss-keys.ts), [모델 조회](../apps/cli/src/abyss-discovery.ts), [공급자 조립](../apps/cli/src/abyss-provider.ts)을 분리했다. 자동완성과 검토는 같은 세션에서 마지막으로 사용한 보조 모델 설정이 같을 때만 런타임을 재사용한다.
- 연결한 기본 공급자도 `abyss --models --refresh opengateway`처럼 명시적으로 조회할 수 있다. `deepseek`와 `openrouter`도 같은 형식이다. 조회 성공 후 서버 목록과 기본 허용 목록의 교집합만 사용한다. 기존 기본 모델이 사라졌다면 `--model`로 활성 모델을 지정해 시작하고 `/model`로 다시 저장한다. 새 모델명·한도·단가는 자동 추정하지 않는다. 키를 교체한 경우 다시 조회한다.
- [승인 범위](../apps/cli/src/abyss-approval.ts)는 기존 작업 폴더 안의 실제 파일, 도구, 전체 인자의 조합이다. 파일 쓰기는 용량과 앞부분을, 편집은 처음 두 변경의 전후 일부를 표시한다. 생략된 부분도 승인 대상이다. 반복 허용은 같은 작업에만 10분간 적용한다. 권한 모드 재설정, 모델 재연결, 세션 교체 시 해제된다. 셸 명령과 독립 검토, 새 파일 생성에는 반복 허용이 없다. 이 확인 절차는 파일 시스템 격리를 제공하지 않는다.
- [시작 화면](../apps/cli/src/ui/view/chrome/welcome-frame.ts)은 너비 계산, 정보, 테두리, 도움말을 공유한다. Abyss의 안내·승인·단축키·상태·사용량 화면에는 한국어를 사용한다. 공급자 원문, 모델 ID, 명령, 키 이름, 프로토콜 필드, 기존 공용 설정 화면은 원래 표기가 남을 수 있다. CLI 표준 오류의 세션 표기는 `세션: <ID>`로 바뀌었다. 자동화에는 턴 JSON의 `sessionId`를 사용한다.
- [복구 검사](../apps/cli/test/abyss-recovery.test.ts)는 임시 작업 폴더와 모의 전송으로 압축, 재시도·취소, 사용량 구분, 모델 교체, 지침 범위, 잠금과 반복 승인을 검사한다. 실제 서비스의 과금과 배포 파일은 별도 검증 대상이다.

## Phase 7 · 실행 효율과 검증 근거

### 쓰기 범위와 승인

기본 쓰기 범위는 세션의 작업 폴더다. 작업이 저장소 일부에 한정되면 해당 폴더를 미리 만들고 `abyss -i --write-root packages/coding-agent`처럼 지정한다. 현재 작업 디렉터리와 읽을 수 있는 파일은 그대로다. [CLI](../apps/cli/src/abyss.ts), 환경변수 `ABYSS_WRITE_ROOT`, [ACP의 선택적 설정](ORCA_INTEGRATION.md#phase-7--작업-폴더와-검증-결과), [세션의 기존 제한](../apps/cli/src/abyss-approval.ts)을 모두 만족하는 가장 좁은 폴더가 적용된다. 상대 경로의 기준은 세션 작업 폴더다. 서로 겹치지 않는 폴더나 누락된 폴더, 심볼릭 링크는 거절한다. 좁힌 범위는 세션에 상대 경로로 기록한다. 재개 후 범위를 넓히려면 새 세션을 시작한다. 자연어로 쓴 작업 범위는 자동으로 해석하지 않는다.

- [파일 도구](../packages/coding-agent/src/core/tools/workspace-writes.ts)는 승인 전과 실제 접근 시에 경로를 검사한다. 대상은 링크가 없는 일반 파일이어야 한다. 한 파일의 겹치지 않는 변경은 기존 `edit.edits[]`로 한 번에 요청할 수 있다.
- 모델의 `bash`와 대화형 셸은 macOS의 `sandbox-exec` 또는 Linux의 `bwrap`으로 쓰기 위치를 제한한다. 실행기는 프로세스당 한 번 실제 샌드박스 실행으로 확인하므로, 이미 샌드박스 안이거나 사용자 이름스페이스가 없는 호스트는 적용할 수 없다는 문구로 거절한다. 적용할 수 없으면 셸 실행을 거절한다. 명령별 임시 폴더를 쓰기 범위 안에 만들고 `TMPDIR`, `TMP`, `TEMP`에 지정한 뒤 종료 시 정리한다. 고정된 외부 경로나 홈 캐시에 쓰는 프로그램은 실패할 수 있다.
- 이 제한은 파일 읽기, 네트워크, 외부 서비스, 다른 프로세스와의 통신을 차단하지 않는다. 신뢰할 수 없는 코드를 위한 완전한 격리를 제공하지 않는다. 세션·설정·결과 파일은 호스트가 별도로 관리한다. 승인은 그대로 적용되며 캐시 조회도 셸 호출의 기존 승인 경로를 통과한다.
- 명시적으로 `--no-write-scope`(`abyss`, `abyss -i`, `abyss acp`) 또는 `ABYSS_NO_WRITE_SCOPE=1`(`true`, `yes`)을 지정하면 작업 폴더 쓰기 제한과 셸 샌드박스를 비활성화해 기본 로컬 파일·셸 도구로 동작한다. 기본값은 변경되지 않는다.

### 테스트 한 번에서 여러 결과 보기

[실행 관리](../packages/coding-agent/src/core/tools/workspace-execution.ts)는 같은 사용자 요청에서 직접 실행한 [지원 명령](../packages/coding-agent/src/core/tools/test-command.ts)의 결과를 최대 8개, 각 120초간 보관한다. 예를 들어 모델이 `bash`에 다음 두 인자를 순서대로 보내면, 입력이 그대로인 성공한 테스트는 한 번만 실행한다.

```json
[
  {"command":"SEED=5 node --test --test-reporter=tap check.test.mjs"},
  {"command":"SEED=5 node --test --test-reporter=tap check.test.mjs","testOutput":"full"}
]
```

- `testOutput`은 `summary`(기본), `failures`(실패 발췌), `full`(도구의 원래 표시 분량)을 지원한다. 상한을 넘으면 전체 출력 파일을 참조한다. 실제로 재사용한 결과에는 원래 실행 시각과 `reused: true`가 남는다. 일반 호출은 통과 건수가 확인된 성공만 자동 재사용한다. 실패 뒤 같은 명령을 그냥 보내면 새로 실행한다. 보기 방식을 명시하면 실패 기록도 다시 볼 수 있다.
- 반복 실험, 성능 측정, 시간이나 외부 서비스에 의존하는 검증에는 `"rerun": true`를 지정한다. 명령 문자열·시드·옵션·제한 시간·세션과 작업 트리의 실행 전후 상태가 일치해야 한다. 가장 최근 사용자 입력 이후의 기록만 쓴다. 파일 수정, 일반 셸 명령, 세션 교체 시 기록을 비운다. 취소나 시간 초과를 재사용하지 않는다.
- Node 테스트, Vitest, pytest, unittest의 일부 직접 호출을 지원한다. 파이프·리디렉션·임의 스크립트를 같은 테스트로 추정하지 않는다. 파일 내용 대신 경로·파일 식별자·크기·변경 시각과 주요 실행 설정을 비교한다. 링크나 특수 파일이 있거나 트리가 8,192개 항목을 넘으면 재사용을 포기한다. 외부 파일, 시계, 모든 환경변수와 비결정적 동작을 감지할 수는 없다.
- [결과 보관](../packages/coding-agent/docs/tool-output-retention.md#workspace-scoped-sessions)에는 명령과 출력 일부가 포함될 수 있다. 실패 시 `ABYSS_HOME/tool-output/<세션별 폴더>/regressions/`의 JSON에 실행 명령, 확인한 시드, 집계, 종료 정보, 진단 발췌와 전체 로그 경로를 저장한다. 실패 입력이 로그에 없으면 재구성할 수 없다. 저장소에 테스트를 임의로 추가하거나 기록된 명령을 자동 실행하지 않는다.

### 보고 수치 확인

[검증 메모](../apps/cli/src/abyss-verification.ts)는 현재 요청의 최근 도구 결과 최대 128개와 보고 문구 앞 100,000자를 대조한다. 제한된 형식의 통과 건수, `30/39 (77%)` 같은 비율, 시간 단위 환산을 확인한다. `1단위 = 5분`처럼 자료에 명시된 환산율은 하나로 일치할 때만 쓴다. 서로 다른 실행을 임의로 합산하지 않는다. 문서 쓰기와 편집 시에는 `.md`, `.mdx`, `.txt`에 새로 넣은 문구를 검사해 도구 결과로 알린다. 최종 답변에는 터미널 알림, 표준 오류 또는 ACP 메시지로 메모를 덧붙인다. 원문을 수정하거나 모델을 추가 호출하지 않는다. 메모가 없어도 보고서 전체의 사실성이 보장되지는 않는다.

[쓰기 범위 검사](../packages/coding-agent/test/workspace-writes.test.ts), [실행 기록 검사](../packages/coding-agent/test/workspace-execution.test.ts), [모의 모델 검사](../apps/cli/test/abyss-workspace.test.ts)는 서로 다른 계층을 검증한다. 설치된 앱의 동작, Linux 격리 환경과 실제 장시간 작업의 소요 시간은 별도 확인 대상이다.
