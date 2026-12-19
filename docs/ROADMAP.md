# Abyss Phase 0–7 · 로드맵과 종료 기준

표는 최초 계획과 단계별 검증 기준이다. [결정 기록](DECISIONS.md)과 [현재 실행 계약](ARCHITECTURE.md)을 함께 확인한다.

| 단계 / 책임 | 작업 | 완료 증거 |
|---|---|---|
| 0 · 설계 리뷰 | 고정 source evidence, baseline, 역할 분리, 라이선스 및 호환 계약 검토 | 다섯 문서, 인용 범위 검사, scope/status 검사. 차단된 검증이 명시되고 리뷰어가 다음 단계 범위를 승인 |
| 1 · Step runtime/CLI | 기존 SDK/host 조합 위 별도 entry, faux provider, 독립 설정, 런타임 이벤트와 무인 deny | Orca 없이 시작 → prompt → tool → session 저장 → 새 프로세스 load. Step CLI/RPC 기존 기능과 테스트 통과. 기존 라이선스/NOTICE 검사 |
| 2 · ACP adapter | initialize/new/load/prompt/cancel, model config, permission, stdout framing. SDK 버전과 실제 협상값 pin | mock ACP client에서 frame 검증, malformed input, in-flight 승인 취소, disconnect, 두번째 prompt busy, 실패한 load, slow reader 테스트. 후발 generation 이벤트 0건, terminal 결과 1건 |
| 3 · Orca 호스트 | 별도 harness ID/launch spec 제안 및 테스트. disposable catalog 및 복원 fixture | Orca의 실제 peer로 모델 변경·tool timeline·승인·취소·재시작 후 동일 세션 load. OpenCode/Codex 등록 회귀 없음. 지원하지 않는 옵션은 효과 없이 명시적 거부 |
| 4 · provider/관찰성 | 각 profile에 정적 설정과 샘플 stream. 통계 비교, cost provenance, 이벤트 redaction | DeepSeek, StepFun, OpenAI, Anthropic, GLM, Qwen, MiniMax, 일반 gateway의 개별 fixture. 출력/캐시/가격 수작업 기대값과 일치. 인증 없는 fake 서버에서 inactive provider 요청 0건. 취소 시 usage 누락을 0과 구분 |
| 5 · 대화형 CLI와 비공식 패치 | [DeepSeek 입력 제안](ARCHITECTURE.md), [Orca 1.4.313 연동](ORCA_INTEGRATION.md) | 터미널에서 제안 수락·무시·전송 분리, 모의 게이트웨이 사용량, ACP 대화 모드 복원과 하위 검토 작업의 시작·종료 검증 |
| 6 · 실행 안정화와 한국어 화면 | [세션 복구와 사용량](ARCHITECTURE.md), 승인 범위, 모델 조회, 공통 시작 화면 | [모의 검사](../apps/cli/test/abyss-recovery.test.ts)에서 한도 도달 후 압축·재개, 재시도 취소, 비용 분리, 반복 승인 만료를 확인한다. 배포 검증은 별도다. |
| 7 · 실행 효율과 검증 근거 | [쓰기 범위와 결과 재사용](ARCHITECTURE.md#phase-7--실행-효율과-검증-근거), 실패 사례 보관, 보고 수치 대조 | [도구 검사](../packages/coding-agent/test/workspace-execution.test.ts)에서 동일 조건 재사용, 시드·입력 변경과 명시적 재실행을 구분한다. [호스트 검사](../apps/cli/test/abyss-workspace.test.ts)에서 범위 유지와 수치 불일치를 확인한다. 실제 성능 향상은 측정 전까지 미확정이다. |
| 후속 · 범위 확장 | 원격 Orca, 역호환 fixture 및 실제 provider opt-in 검증 | 로컬/원격 지원 표, subprocess teardown과 가용성 검증. 버전 pin과 upstream 재검증 절차. 실계정 사용은 별도 범위/승인 후 진행 |

### 교차 검증

- 동일 trace에서 snapshot 2건과 terminal usage 1건을 전송하고 attempt 1회로 집계한다. retry 뒤 최종 실패, partial usage, cache-only 입력, Anthropic 5m/1h cache write, reasoning 포함/분리, 0/누락, 가격표 없는 모델, compaction 및 branch fork를 별도 fixture로 둔다. [packages/providers/src/models.ts:893–912](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/providers/src/models.ts#L893-L912) [packages/core/src/session/usage.ts:9–96](https://github.com/anomalyco/opencode/blob/05e07a5d4b39381908161ffe98508d9622440b8b/packages/core/src/session/usage.ts#L9-L96)
- 승인 응답과 취소, EOF와 retry, replay와 live 전환, model switch와 prompt를 각각 경합시킨다. child 종료 전 SIGTERM/timeout은 세션 기록의 결과를 고의로 조작하지 않고 다음 load에서 검출한다. [packages/coding-agent/src/core/agent-session.ts:3312–3333](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/src/core/agent-session.ts#L3312-L3333) [src/main/acp/session/start/acp-structured-handshake.ts:153–235](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/session/start/acp-structured-handshake.ts#L153-L235) [packages/cli-rs/crates/acp/src/turn.rs:156–224](https://github.com/anomalyco/opencode/blob/05e07a5d4b39381908161ffe98508d9622440b8b/packages/cli-rs/crates/acp/src/turn.rs#L156-L224)
- 병합 전 root check와 격리 `./test.sh`를 실행하고 관련 모듈 회귀를 추가한다. Phase 0에는 기존 의존성이 없어 실행하지 않았다. 필요 최소 빌드·fixture는 구현 단계에서 별도 승인된 환경을 사용한다. [package.json:13–20](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/package.json#L13-L20) [test.sh:11–38](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/test.sh#L11-L38)

### 위험 및 중단 기준

| 위험 | 중단 조건과 대응 |
|---|---|
| 상류 fork 비용 | 루프·세션 포맷 복제가 필요하면 의존성 seam으로 범위를 재설계한다. 승인되기 전에는 adapter만 유지한다. |
| Orca 호스트 결합 | 일반 ACP로 UI가 연결되지 않으면 등록, model option, 허용된 vendor extension을 한 항목씩 확인한다. OpenCode를 사칭하는 우회는 선택지에서 제외한다. |
| 신뢰 경계 | disabled provider가 네트워크를 열거나, 권한 응답이 바뀐 tool call에 적용되거나, 로그에 auth가 포함되면 구현 단계의 수용 기준을 충족하지 못한다. |
| 추정 비용 오해 | provider별 필드 의미와 가격 출처를 fixture로 검증할 수 없다면 unknown으로 출시한다. |
| 호환성 회귀 | 기존 checkout의 도구·기능·테스트 동작이 변하면 새로운 entry에서만 변경되도록 조합을 되돌린다. |

### Phase 1 실행 방법

저장소 루트에서 `pnpm abyss --model faux/faux-1 "hello"`를 실행하면 로컬 가짜 공급자가 Step Code의 Agent Loop를 통해 읽기 전용 도구 `count_turns`를 호출한다. 응답은 stdout에, 세션 ID는 stderr에 출력한다. 같은 작업 디렉터리에서 `pnpm abyss --resume <session-id> "again"`으로 다음 턴을 실행한다. 응답의 숫자는 현재 브랜치에 기록된 사용자 메시지 수다.

빌드 후에는 원하는 작업 디렉터리에서 `node /path/to/Step-Code/apps/cli/dist/abyss.js --model faux/faux-1 "hello"` 형태로 직접 실행할 수 있다. 세션은 기본적으로 `~/.abyss/sessions`에 저장한다. 별도 저장소를 쓰려면 시작과 재개 시 같은 절대 경로를 `ABYSS_HOME`에 지정한다. 이 버전은 호출당 한 턴을 처리한다. 모델 응답은 입력을 반복하며 파일 편집·셸 도구는 제공하지 않는다.
