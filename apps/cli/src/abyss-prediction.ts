import type { SessionManager } from "@abyss/coding-agent";
import { contentText } from "@abyss/providers";
import { type Catalog, fakeId } from "./abyss-catalog.ts";
import { auxiliaryRequest, savedModel } from "./abyss-runtime.ts";

export function cleanSuggestion(text: string) {
	if (!text || text === "NONE" || text.length > 180 || /^[!/]/u.test(text) || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text))
		return "";
	return text;
}

export function predictionTarget(active: string, choices: Catalog, explicit = choices.explicitPrediction) {
	const preset = choices.models.get(active);
	if (active === fakeId || !preset) return undefined;
	if (explicit) return explicit;
	if (!preset.gateway && !preset.localKeyHome) return undefined;
	return active.startsWith("opengateway/") ? (choices.predictionModel ?? active) : active;
}

export async function predictNext(current: SessionManager, latest: Catalog, signal: AbortSignal, explicit?: string) {
	const target = predictionTarget(savedModel(current, latest), latest, explicit);
	if (!target || !latest.models.has(target)) return "";
	const recent = current
		.getBranch()
		.flatMap((entry) => {
			if (entry.type !== "message") return [];
			const { role } = entry.message;
			if (role !== "user" && role !== "assistant") return [];
			const text = contentText(entry.message.content).slice(-800);
			return text ? [{ role, text }] : [];
		})
		.slice(-4);
	return cleanSuggestion(
		await auxiliaryRequest(current, latest, target, "prediction", JSON.stringify(recent), signal),
	);
}
