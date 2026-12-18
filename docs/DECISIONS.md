# Abyss Phase 0 · 결정 기록

상태는 **확정 요구**, **리뷰 제안**, **미결**로 표시한다. 확정 요구는 사용자 지시에서 왔다. 이전에 별도로 승인된 설계 기록은 제공되지 않았다.

| ID | 상태 | 결정과 근거 |
|---|---|---|
| D01 | 확정 요구 | “Orca orchestrates. Abyss executes.” Abyss는 모델 독립형 standalone CLI다. Orca의 worker/worktree 관리를 복제하지 않는다. |
| D02 | 확정 요구 | 이 단계는 지정된 문서 다섯 개만 작성한다. 코드·테스트·라이선스·저작권·Git remotes 변경과 커밋·푸시를 금지한다. |
| D03 | 리뷰 제안 | ACP-first, 별도 CLI와 공통 runtime. Orca가 이미 호출하는 initialize/session/permission 계약과 OpenCode의 stdio host 실례를 근거로 한다. Step RPC는 기존 호환 표면으로 보존하고 Abyss는 추가 adapter로 구현한다. [src/main/acp/protocol/acp-session-runtime.ts:94–116](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/protocol/acp-session-runtime.ts#L94-L116) [src/main/acp/protocol/acp-session-runtime.ts:164–279](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/protocol/acp-session-runtime.ts#L164-L279) [packages/cli/src/commands/handlers/acp.ts:24–40](https://github.com/anomalyco/opencode/blob/05e07a5d4b39381908161ffe98508d9622440b8b/packages/cli/src/commands/handlers/acp.ts#L24-L40) |
| D04 | 리뷰 제안 | 공개 registry와 기존 session lifecycle을 먼저 사용한다. 확장 hook은 도구/모델 등록과 정책 연결에 적합하나, host 세션 소유권 및 오류·drain 계약까지 대신할 증거가 없다. 필요한 작은 API만 fixture를 근거로 공개한다. [packages/coding-agent/src/core/extensions/runner.ts:365–425](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/src/core/extensions/runner.ts#L365-L425) [packages/coding-agent/src/core/agent-session.ts:3312–3333](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/src/core/agent-session.ts#L3312-L3333) [packages/contracts/src/in-process/session-handle.ts:85–168](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/contracts/src/in-process/session-handle.ts#L85-L168) |
| D05 | 리뷰 제안 | 선택적 활성화와 명시적 dialect. Step 제품 인증과 discovery는 해당 profile에 국한하며 커스텀 endpoint와 인증/단가 출처를 별도 선언한다. [packages/coding-agent/src/core/model-runtime.ts:687–727](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/src/core/model-runtime.ts#L687-L727) [packages/providers/src/step-provider/index.ts:259–346](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/providers/src/step-provider/index.ts#L259-L346) |
| D06 | 리뷰 제안 | 식별 가능한 usage와 실패 이벤트를 로컬에 저장한다. ACP 표준 사용량 projection과 비용 원장을 분리하고 불완전한 측정치를 보존한다. [packages/core/src/session/usage.ts:29–96](https://github.com/anomalyco/opencode/blob/05e07a5d4b39381908161ffe98508d9622440b8b/packages/core/src/session/usage.ts#L29-L96) [src/main/acp/timeline/acp-context-usage.ts:163–171](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/src/main/acp/timeline/acp-context-usage.ts#L163-L171) |
| D07 | 확정 요구 | 기존 저작권과 라이선스 보존. Step Code의 MIT에 Mario Zechner와 Step Code가 명시되어 있다. 비교한 OpenCode·Orca의 루트 MIT 고지도 각각 유지 대상이며 향후 코드 재사용은 파일·번들별 조건까지 확인한다. 이번에는 구현 코드나 assets를 이식하지 않았다. [LICENSE:1–21](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/LICENSE#L1-L21) [LICENSE-STATUS.md:1–11](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/LICENSE-STATUS.md#L1-L11) [LICENSE:1–21](https://github.com/anomalyco/opencode/blob/05e07a5d4b39381908161ffe98508d9622440b8b/LICENSE#L1-L21) [LICENSE:1–21](https://github.com/stablyai/orca/blob/f742f1e9b514a4af3a4e9df926030a5ddd4520c3/LICENSE#L1-L21) |

## 리뷰 요청과 미결 질문

1. **Orca 호스트 담당** · 첫 출시를 로컬 등록으로 제한해도 되는가? generic ACP registration을 도입할지 Abyss 전용 spec으로 시작할지, 설치 프로그램과 원격 agent allowlist의 소유자를 확인한다.
2. **런타임 담당** · 독립 설정 위치와 session 포맷을 새 namespace로 시작할지, 기존 Step transcript import를 공식 지원할지 결정한다. 프로세스 단절 저널링과 다중 프로세스 락의 공개 seam을 확인한다.
3. **프로토콜 담당** · Orca 최소 버전, ACP SDK pin, `load` 외에 `resume`/fork/close가 필요한지 확인한다. session model 선택과 approval cancel의 양방향 fixture를 먼저 합의한다.
4. **모델 담당** · 각 공급자가 지원해야 할 상품·endpoint·auth와 가격 출처를 지정한다. 특히 StepFun 일반 API와 Step 전용 계정 모델, Qwen 지역 상품, GLM 플랫폼, MiniMax dialect를 각각 분리한다.
5. **관찰성 담당** · turn/attempt 레코드의 보존 기간, 실패 캡처와 로깅 기본값, Orca에 노출할 usage 범위를 결정한다. 가격 미확정 표시와 사용자 공유 데이터를 검토한다.

[상류 근거](UPSTREAM_ANALYSIS.md)와 [단계별 수용 기준](ROADMAP.md)을 함께 검토한 뒤 D03–D06의 승인 여부를 기록한다.
