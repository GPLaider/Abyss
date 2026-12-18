import { randomUUID } from "node:crypto";
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type Static, Type } from "@abyss/providers";
import { Value } from "typebox/value";

function writePrivate(path: string, text: string) {
	const temp = `${path}.${randomUUID()}`;
	const fd = openSync(temp, "wx", 0o600);
	try {
		try {
			writeFileSync(fd, text);
		} finally {
			closeSync(fd);
		}
		renameSync(temp, path);
	} catch (error) {
		if (existsSync(temp)) unlinkSync(temp);
		throw error;
	}
}

const strict = { additionalProperties: false };
const rate = Type.Number({ minimum: 0, maximum: 1e9 });
const count = Type.Integer({ minimum: 1, maximum: 1e9 });
const price = Type.Object(
	{
		version: Type.String({ pattern: "^[A-Za-z0-9._-]{1,64}$" }),
		input: rate,
		output: rate,
		cacheRead: rate,
		cacheWrite: rate,
		cacheWrite1h: Type.Optional(rate),
	},
	strict,
);
const model = Type.Object(
	{
		id: Type.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$" }),
		contextWindow: count,
		maxTokens: count,
		reasoning: Type.Optional(Type.Boolean()),
		disablePredictionThinking: Type.Optional(Type.Boolean()),
		usdPerMillion: Type.Optional(price),
	},
	strict,
);
const profile = Type.Object(
	{
		id: Type.String({ pattern: "^[a-z][a-z0-9_-]{0,47}$" }),
		enabled: Type.Boolean(),
		api: Type.Union([
			Type.Literal("openai-completions"),
			Type.Literal("openai-responses"),
			Type.Literal("anthropic-messages"),
		]),
		baseUrl: Type.String(),
		keyEnv: Type.Optional(Type.String({ pattern: "^[A-Z][A-Z0-9_]*_API_KEY$" })),
		discovery: Type.Optional(Type.Union([Type.Literal("static"), Type.Literal("remote")])),
		models: Type.Array(model, { minItems: 1 }),
	},
	strict,
);
export const modelRef = Type.String({ pattern: "^[a-z][a-z0-9_-]{0,47}/[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$" });
const config = Type.Object(
	{
		profiles: Type.Array(profile),
		defaultModel: Type.Optional(modelRef),
		predictionModel: Type.Optional(modelRef),
	},
	strict,
);
export type Profile = Static<typeof profile>;
export type ModelConfig = Static<typeof model>;
export type Selection = { profile: Profile; model: Static<typeof model>; gateway?: boolean; localKeyHome?: string };
export const modelIdSchema = Type.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$" });
export const profileIdSchema = Type.String({ pattern: "^[a-z][a-z0-9_-]{0,47}$" });

export type Price = Static<typeof price>;

export function abyssHome() {
	return resolve(process.env.ABYSS_HOME || join(homedir(), ".abyss"));
}

export function read(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		throw new Error("설정 또는 모델 목록을 읽지 못했습니다.");
	}
}

export function validateProfile(p: Profile) {
	if (!Value.Check(profile, p)) throw new Error("공급자 설정 형식이 올바르지 않습니다.");
	const url = URL.parse(p.baseUrl);
	const local = url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	if (
		!url ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		(!local && (!p.keyEnv || url.protocol !== "https:")) ||
		(local && !["http:", "https:"].includes(url.protocol)) ||
		(url.protocol === "http:" && p.keyEnv)
	)
		throw new Error("HTTPS와 keyEnv를 사용하거나 키가 필요 없는 로컬 주소를 지정하세요.");
	if (
		new Set(p.models.map((m) => m.id)).size !== p.models.length ||
		p.models.some((m) => m.maxTokens > m.contextWindow)
	)
		throw new Error("모델 한도가 잘못되었거나 ID가 중복되었습니다.");
}

export function profiles(home: string) {
	const path = join(home, "providers.json");
	const data = existsSync(path) ? read(path) : { profiles: [] };
	if (!Value.Check(config, data)) throw new Error("providers.json 설정이 올바르지 않습니다.");
	const ids = new Set(["faux"]);
	for (const p of data.profiles) {
		if (ids.has(p.id)) throw new Error("공급자 ID가 중복되었거나 예약된 이름입니다.");
		ids.add(p.id);
		validateProfile(p);
	}
	return { ...data, reserved: ids, profiles: data.profiles.filter((p) => p.enabled) };
}

export function upsertCustomProfile(next: Profile, home = abyssHome()) {
	if (next.id === "faux") throw new Error("faux는 예약된 공급자 ID입니다.");
	validateProfile(next);
	const path = join(home, "providers.json");
	const raw = existsSync(path) ? read(path) : { profiles: [] };
	if (!Value.Check(config, raw)) throw new Error("providers.json 설정이 올바르지 않습니다.");
	const list = [...raw.profiles];
	const idx = list.findIndex((item) => item.id === next.id);
	if (idx >= 0) {
		const existing = list[idx]!;
		const mergedModels = [...existing.models];
		for (const item of next.models) {
			if (!mergedModels.some((m) => m.id === item.id)) mergedModels.push(item);
		}
		list[idx] = { ...next, models: mergedModels };
	} else {
		list.push(next);
	}
	const updated = { ...raw, profiles: list };
	if (!Value.Check(config, updated)) throw new Error("providers.json 설정이 올바르지 않습니다.");
	mkdirSync(home, { recursive: true, mode: 0o700 });
	writePrivate(path, `${JSON.stringify(updated, null, 2)}\n`);
	return next;
}
