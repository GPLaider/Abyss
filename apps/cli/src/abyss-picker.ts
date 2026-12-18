import { Value } from "typebox/value";
import { addPresetModel, catalog, fakeId, quickChoices, saveQuickKey, upsertCustomProfile } from "./abyss-catalog.ts";
import { modelIdSchema, type Profile, profileIdSchema } from "./abyss-profiles.ts";

export interface ModelDialogs {
	select(title: string, items: string[]): Promise<string | undefined>;
	secret(title: string): Promise<string | undefined>;
	input?(title: string, placeholder?: string): Promise<string | undefined>;
}

const CUSTOM_MODEL_OPTION = "✎ 모델 ID 직접 입력…";
const CONNECT_PROVIDER_OPTION = "+ 공급자 연결 · API 키 관리…";
const ADD_CUSTOM_ENDPOINT_OPTION = "+ 로컬 / 커스텀 엔드포인트 추가 (Ollama · Custom URL)";

async function connectCustomEndpoint(dialogs: ModelDialogs, home?: string): Promise<string | undefined> {
	if (!dialogs.input) throw new Error("현재 환경에서는 커스텀 엔드포인트 입력을 지원하지 않습니다.");
	const apiChoices: ReadonlyArray<{ label: string; api: Profile["api"] }> = [
		{ label: "OpenAI 호환 (openai-completions · Ollama / vLLM / Gateway)", api: "openai-completions" },
		{ label: "OpenAI Responses (openai-responses)", api: "openai-responses" },
		{ label: "Anthropic Messages (anthropic-messages)", api: "anthropic-messages" },
	];
	const pickedApi = await dialogs.select(
		"커스텀 공급자 · API 형식 선택",
		apiChoices.map((item) => item.label),
	);
	if (!pickedApi) return;
	const api = apiChoices.find((item) => item.label === pickedApi)?.api;
	if (!api) return;

	const rawUrl = await dialogs.input("기본 URL 입력 (예: http://127.0.0.1:11434/v1 또는 https://example.com/v1)");
	const baseUrl = rawUrl?.trim();
	if (!baseUrl) return;
	const parsed = URL.parse(baseUrl);
	const isLocal = !!parsed && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);

	const rawId = await dialogs.input(
		isLocal ? "공급자 ID 입력 (영소문자·숫자, 예: ollama)" : "공급자 ID 입력 (영소문자·숫자, 예: mygateway)",
	);
	const id = rawId?.trim().toLowerCase();
	if (!id) return;
	if (!Value.Check(profileIdSchema, id)) throw new Error("공급자 ID는 영소문자로 시작하는 48자 이하여야 합니다.");

	const rawModel = await dialogs.input("모델 ID 입력 (예: qwen2.5-coder:32b 또는 deepseek-chat)");
	const modelId = rawModel?.trim();
	if (!modelId) return;
	if (!Value.Check(modelIdSchema, modelId)) throw new Error("모델 ID 형식이 올바르지 않습니다.");

	let keyEnv: string | undefined;
	if (!isLocal || parsed.protocol === "https:") {
		const rawEnv = await dialogs.input(
			isLocal
				? "API 키 환경 변수명 (로컬 무인증이면 비워두고 Enter)"
				: "API 키 환경 변수명 (_API_KEY로 끝나야 함, 예: CUSTOM_API_KEY)",
		);
		if (rawEnv === undefined) return;
		const trimmed = rawEnv.trim();
		if (trimmed) keyEnv = trimmed;
	}

	upsertCustomProfile(
		{
			id,
			enabled: true,
			api,
			baseUrl,
			...(keyEnv ? { keyEnv } : {}),
			models: [{ id: modelId, contextWindow: 128_000, maxTokens: 32_768 }],
		},
		home,
	);
	return `${id}/${modelId}`;
}

async function connectProvider(dialogs: ModelDialogs, query: string, home?: string): Promise<string | undefined> {
	const choices = quickChoices(home);
	const filter = query.toLowerCase().trim();
	const rows = new Map<string, { kind: "preset"; id: string } | { kind: "custom" }>();
	for (const p of choices) {
		if (p.managed) continue;
		if (filter && !p.id.includes(filter) && !p.name.toLowerCase().includes(filter)) continue;
		rows.set(`+ ${p.name} · ${p.ready ? "연결됨 (모델 추가 / 키 교체)" : "API 키 추가"}`, {
			kind: "preset",
			id: p.id,
		});
	}
	if (
		dialogs.input &&
		(!filter || "custom".includes(filter) || "ollama".includes(filter) || "local".includes(filter))
	) {
		rows.set(ADD_CUSTOM_ENDPOINT_OPTION, { kind: "custom" });
	}
	if (!rows.size) throw new Error("연결 가능한 공급자가 없거나 providers.json에서 관리 중입니다.");
	const picked = await dialogs.select("공급자 연결 · API 키 관리", [...rows.keys()]);
	if (!picked) return;
	const action = rows.get(picked);
	if (!action) return;
	if (action.kind === "custom") return connectCustomEndpoint(dialogs, home);

	const provider = choices.find((p) => p.id === action.id)!;
	const modelChoices = [...provider.presets, ...(dialogs.input ? [CUSTOM_MODEL_OPTION] : [])];
	if (!modelChoices.length) throw new Error("조회된 지원 모델이 없습니다. --refresh로 목록을 다시 확인하세요.");
	const selectedRow = await dialogs.select(`${provider.name} · 모델 선택`, modelChoices);
	if (!selectedRow) return;

	let ref = selectedRow;
	if (selectedRow === CUSTOM_MODEL_OPTION) {
		const typed = await dialogs.input?.(`${provider.name} · 추가할 모델 ID 입력`);
		if (!typed?.trim()) return;
		ref = addPresetModel(provider.id, typed, home);
	} else if (!provider.presets.includes(selectedRow)) {
		return;
	}

	const promptTitle = provider.ready
		? `${provider.name} API 키 교체 (기존 키 유지: 비우고 Enter · Esc 취소)`
		: `${provider.name} API 키 · Abyss 전용 로컬 파일에 저장 (0600) · Esc 취소`;
	const key = await dialogs.secret(promptTitle);
	if (key === undefined) return;
	if (!provider.ready || key.trim() !== "") {
		saveQuickKey(provider.id, key, home);
	}
	return ref;
}

export async function pickModel(dialogs: ModelDialogs, current: string, query = "", home?: string) {
	const search = query.toLowerCase().trim();
	if (search === "add" || search === "connect") {
		return connectProvider(dialogs, "", home);
	}
	if (search.startsWith("add ") || search.startsWith("connect ")) {
		const sub = search.slice(search.indexOf(" ") + 1).trim();
		return connectProvider(dialogs, sub, home);
	}

	const all = catalog(home);
	const choices = quickChoices(home);
	const providerNames = new Map(choices.map((p) => [p.id, p.name]));

	if (search && (search === fakeId || all.models.has(search))) {
		return search;
	}

	const rows = new Map<string, { kind: "model"; ref: string } | { kind: "connect" } | { kind: "custom" }>();
	for (const [ref, entry] of all.models) {
		if (search && !ref.toLowerCase().includes(search)) continue;
		const providerLabel = providerNames.get(entry.profile.id) ?? entry.profile.id;
		const label = `${ref === current ? "✓ " : ""}${providerLabel}  ·  ${entry.model.id}`;
		rows.set(label, { kind: "model", ref });
	}
	if (!search || fakeId.includes(search) || "offline".includes(search)) {
		rows.set(`${current === fakeId ? "✓ " : ""}오프라인 모의 모델  ·  ${fakeId}`, { kind: "model", ref: fakeId });
	}
	rows.set(CONNECT_PROVIDER_OPTION, { kind: "connect" });
	if (dialogs.input) {
		rows.set(ADD_CUSTOM_ENDPOINT_OPTION, { kind: "custom" });
	}

	const row = await dialogs.select("모델 선택 · 공급자 연결", [...rows.keys()]);
	if (!row) return;
	const action = rows.get(row);
	if (!action) return;
	if (action.kind === "model") return action.ref;
	if (action.kind === "custom") return connectCustomEndpoint(dialogs, home);
	return connectProvider(dialogs, search, home);
}

/** Backwards-compatible export name for existing tests/callers. */
export const pickDeepSeek = pickModel;
