import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Type } from "@abyss/providers";
import { Value } from "typebox/value";
import { cached, cachePath } from "./abyss-discovery.ts";
import { gatewayPath, keyPath, savePrivate } from "./abyss-keys.ts";
import { gateway, quickProfiles, services } from "./abyss-presets.ts";
import {
	abyssHome,
	type ModelConfig,
	modelIdSchema,
	modelRef,
	profiles,
	read,
	type Selection,
} from "./abyss-profiles.ts";

export { refreshCatalog } from "./abyss-discovery.ts";
export { saveQuickKey } from "./abyss-keys.ts";
export { abyssHome, type Price, upsertCustomProfile } from "./abyss-profiles.ts";
export { selectedProvider } from "./abyss-provider.ts";
export const fakeId = "faux/faux-1";

const customModelsSchema = Type.Record(Type.String({ pattern: "^[a-z][a-z0-9_-]{0,47}$" }), Type.Array(modelIdSchema));

function customModelsPath(home: string) {
	return join(home, "custom-models.json");
}

function loadCustomModels(home: string): Record<string, string[]> {
	const path = customModelsPath(home);
	if (!existsSync(path)) return {};
	const data = read(path);
	if (!Value.Check(customModelsSchema, data)) throw new Error("custom-models.json 설정이 올바르지 않습니다.");
	return data;
}

export function addPresetModel(providerId: string, rawModelId: string, home = abyssHome()) {
	if (!services.has(providerId)) throw new Error("알 수 없는 기본 공급자입니다.");
	const id = rawModelId.trim();
	if (!Value.Check(modelIdSchema, id)) throw new Error("모델 ID 형식이 올바르지 않습니다.");
	const current = loadCustomModels(home);
	const existing = current[providerId] ?? [];
	if (!existing.includes(id)) {
		mkdirSync(home, { recursive: true, mode: 0o700 });
		savePrivate(
			customModelsPath(home),
			`${JSON.stringify({ ...current, [providerId]: [...existing, id] }, null, 2)}\n`,
		);
	}
	return `${providerId}/${id}`;
}

export function saveQuickModel(value: string, home = abyssHome()) {
	const choices = catalog(home);
	if (value !== fakeId && !choices.models.has(value)) throw new Error("지원되지 않는 모델입니다.");
	mkdirSync(home, { recursive: true, mode: 0o700 });
	savePrivate(join(home, "quick-model.json"), JSON.stringify(value));
}

export function quickChoices(home = abyssHome()) {
	const choices = catalog(home);
	const configured = choices.configured;
	const customModels = loadCustomModels(home);
	return quickProfiles.map((p) => {
		const models = Array.from(choices.models)
			.filter(([, entry]) => entry.profile.id === p.id && entry.profile === p)
			.map(([ref]) => ref);
		const refreshed = choices.discovery.some((item) => item.profile === p.id && item.source === "remote");
		const extra = (customModels[p.id] ?? []).filter((id) => !p.models.some((m) => m.id === id));
		const allIds = [...p.models.map((m) => m.id), ...extra];
		const presets = allIds
			.filter((id) => !refreshed || models.includes(`${p.id}/${id}`))
			.map((id) => `${p.id}/${id}`);
		return {
			id: p.id,
			name: services.get(p.id)!,
			models,
			presets,
			managed: configured.has(p.id),
			ready:
				models.length > 0 &&
				(configured.has(p.id) || existsSync(keyPath(home, p.id)) || (p === gateway && existsSync(gatewayPath()))),
		};
	});
}

export function catalog(home = abyssHome()) {
	const settings = profiles(home);
	const customModels = loadCustomModels(home);
	const models = new Map<string, Selection>();
	const discovery = [];
	for (const p of settings.profiles) {
		const remote = p.discovery === "remote";
		const saved = remote ? cached(cachePath(home, p)) : undefined;
		discovery.push({
			profile: p.id,
			source: remote ? "remote" : "static",
			updatedAt: saved?.at || null,
			failedAt: saved?.failedAt ?? null,
		});
		for (const m of p.models) {
			if (remote && !saved?.ids.includes(m.id)) continue;
			models.set(`${p.id}/${m.id}`, { profile: p, model: m });
		}
	}
	const connected = process.env.ABYSS_OPENGATEWAY === "1";
	for (const p of quickProfiles) {
		if (settings.reserved.has(p.id)) continue;
		const local = existsSync(keyPath(home, p.id));
		if (!local && !(p === gateway && connected)) continue;
		const saved = cached(cachePath(home, p));
		const extra: ModelConfig[] = (customModels[p.id] ?? [])
			.filter((id) => !p.models.some((m) => m.id === id))
			.map((id) => ({ id, contextWindow: 128_000, maxTokens: 32_768 }));
		for (const m of [...p.models, ...extra]) {
			if (saved?.at && !saved.ids.includes(m.id)) continue;
			models.set(`${p.id}/${m.id}`, {
				profile: p,
				model: m,
				...(local ? { localKeyHome: home } : { gateway: true }),
			});
		}
		discovery.push({
			profile: p.id,
			source: saved?.at ? "remote" : "static",
			updatedAt: saved?.at || null,
			failedAt: saved?.failedAt ?? null,
		});
	}
	const preferredPath = join(home, "quick-model.json");
	const preferred = existsSync(preferredPath) ? read(preferredPath) : undefined;
	if (preferred !== undefined && !Value.Check(modelRef, preferred))
		throw new Error("quick-model.json 설정이 올바르지 않습니다.");
	const bridged = connected && !settings.reserved.has(gateway.id);
	const options = [
		{ value: fakeId, name: "오프라인 모의 모델" },
		...Array.from(models.keys(), (value) => ({ value, name: value })),
	];
	return {
		home,
		options,
		discovery,
		configured: settings.reserved,
		defaultModel: typeof preferred === "string" ? preferred : fakeId,
		explicitPrediction: settings.predictionModel,
		predictionModel: settings.predictionModel ?? (bridged ? `opengateway/${gateway.models[1]!.id}` : undefined),
		models,
	};
}
export type Catalog = ReturnType<typeof catalog>;
