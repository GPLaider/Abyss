import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Static, Type } from "@abyss/providers";
import { Value } from "typebox/value";
import { gatewayPath, keyPath, privateKey } from "./abyss-keys.ts";
import { gateway, quickProfiles } from "./abyss-presets.ts";
import { abyssHome, type Profile, profiles, read } from "./abyss-profiles.ts";

const snapshot = Type.Object(
	{ at: Type.Integer(), ids: Type.Array(Type.String()), failedAt: Type.Optional(Type.Integer()) },
	{ additionalProperties: false },
);
const listing = Type.Object({
	data: Type.Array(Type.Object({ id: Type.String() })),
	has_more: Type.Optional(Type.Boolean()),
});
export function cachePath(home: string, p: Profile) {
	const key = createHash("sha256")
		.update(JSON.stringify([p.id, p.api, p.baseUrl, p.keyEnv]))
		.digest("hex");
	return join(home, "catalog", `${key}.json`);
}

export function cached(path: string) {
	if (!existsSync(path)) return;
	const value = read(path);
	if (!Value.Check(snapshot, value)) throw new Error("저장된 모델 목록이 올바르지 않습니다.");
	return value;
}

export async function refreshCatalog(id: string) {
	const home = abyssHome();
	const settings = profiles(home);
	const preset = !settings.reserved.has(id) ? quickProfiles.find((p) => p.id === id) : undefined;
	const keyFile =
		preset && existsSync(keyPath(home, id))
			? keyPath(home, id)
			: preset === gateway && process.env.ABYSS_OPENGATEWAY === "1"
				? gatewayPath()
				: undefined;
	const p = keyFile ? preset : settings.profiles.find((p) => p.id === id && p.discovery === "remote");
	if (!p) throw new Error("활성 원격 공급자 또는 연결된 기본 공급자를 선택하세요.");
	const path = cachePath(home, p);
	const previous = cached(path);
	mkdirSync(join(home, "catalog"), { recursive: true, mode: 0o700 });
	function save(value: Static<typeof snapshot>) {
		const temp = `${path}.${randomUUID()}`;
		writeFileSync(temp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
		renameSync(temp, path);
	}
	const anthropic = p.api === "anthropic-messages";
	const headers = new Headers();
	if (p.keyEnv || keyFile) {
		const key = keyFile ? privateKey(keyFile) : p.keyEnv ? process.env[p.keyEnv] : undefined;
		if (!key || !/^[!-~]+$/.test(key)) throw new Error("선택한 공급자에 유효한 API 키가 필요합니다.");
		headers.set(anthropic ? "x-api-key" : "Authorization", anthropic ? key : `Bearer ${key}`);
	}
	if (anthropic) headers.set("anthropic-version", "2023-06-01");
	let ids: string[];
	try {
		const response = await fetch(p.baseUrl.replace(/\/+$/, "") + (anthropic ? "/v1/models" : "/models"), {
			headers,
			redirect: "error",
			signal: AbortSignal.timeout(10000),
		});
		if (!response.ok) throw new Error();
		const body: unknown = await response.json();
		if (!Value.Check(listing, body) || body.has_more) throw new Error();
		const available = new Set(body.data.map((m) => m.id));
		ids = p.models.map((m) => m.id).filter((name) => available.has(name));
	} catch {
		save({ ...(previous ?? { ids: [], at: 0 }), failedAt: Date.now() });
		throw new Error("모델 조회에 실패해 이전 목록을 유지했습니다.");
	}
	save({ ids, at: Date.now() });
}
