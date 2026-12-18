// Exercises the patched host and real composer without Electron, API keys or a model request.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setImmediate as tick } from "node:timers/promises";

if (!process.argv[2]) throw new Error("패치를 적용한 Orca 소스 경로가 필요합니다.");
const root = resolve(process.argv[2]);
process.chdir(root);
const orca = createRequire(join(root, "package.json"));
orca("tsx/cjs");
const { acpTurnsDialectDeps } = orca("./src/main/acp/session/start/acp-turns-dialect-deps.ts");
const { clearAbyssSuggestion } = orca("./src/main/acp/session/abyss-suggestions.ts");
const { structuredAgentSessionEphemeralPublications } = orca(
	"./src/main/native-chat/agent-session-wire/journal-ingress/structured-agent-session-ephemeral-publications.ts",
);
const { acceptNativeChatPromptSuggestion } = orca(
	"./src/renderer/src/components/native-chat/composer/editor/native-chat-prompt-suggestion-accept.ts",
);

let visible = null;
let calls = 0;
let enabled = false;
const prefs = { readers: new Set(), enabled: () => enabled };
const child = {
	sessionId: "host",
	spec: { agent: "abyss", dialect: {} },
	journalClosed: null,
	turns: { running: false },
	events: structuredAgentSessionEphemeralPublications({
		submit: (item) => item.run({ publishPromptSuggestion: (value) => { visible = value; } }),
	}),
	connection: {
		async requestExtension(method, params) {
			calls++;
			assert.equal(method, "_abyss/predict");
			assert.deepEqual(params, { sessionId: "provider" });
			return { id: "leaf", text: "테스트도 실행해줘" };
		},
	},
};
const { onPromptsDone } = acpTurnsDialectDeps({ spec: child.spec }, child, "provider", Date.now, prefs);
onPromptsDone();
prefs.readers.add("host");
onPromptsDone();
enabled = true;
child.turns.running = true;
onPromptsDone();
child.turns.running = false;
prefs.readers.clear();
onPromptsDone();
assert.equal(calls, 0);
prefs.readers.add("host");
onPromptsDone();
clearAbyssSuggestion(child);
await tick();
assert.equal(visible, null);
onPromptsDone();
await tick();
assert.equal(calls, 2);
assert.equal(visible?.text, "테스트도 실행해줘");

let draft = "";
const input = { get value() { return draft; }, focus() {}, insertText(text) { draft += text; } };
let prevented = 0;
const tab = { key: "Tab", preventDefault() { prevented++; } };
const accept = (event, composing = false) =>
	acceptNativeChatPromptSuggestion(event, visible.text, input, () => composing);
assert.equal(accept(tab, true), false);
assert.equal(accept({ ...tab, shiftKey: true }), false);
assert.equal(accept(tab), true);
assert.equal(accept(tab), false);
assert.equal(draft, "테스트도 실행해줘");
assert.equal(prevented, 1);
console.log("Orca 제안 설정, 구독, 지연 응답 차단, 한글 조합, Tab 삽입 검증 통과");
