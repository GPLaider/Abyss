import { createProvider, envApiKeyAuth } from "@abyss/providers";
import { getApiProvider } from "@abyss/providers/compat";
import { gatewayPath, keyPath, privateKey } from "./abyss-keys.ts";
import { gateway, quickProfiles, services } from "./abyss-presets.ts";
import type { Selection } from "./abyss-profiles.ts";
export function selectedProvider({ profile: p, model: m, gateway: linked, localKeyHome }: Selection) {
	const api = getApiProvider(p.api);
	if (!api) throw new Error("지원하지 않는 모델 API입니다.");
	if (linked && p !== gateway) throw new Error("OpenGateway 주소가 올바르지 않습니다.");
	if (localKeyHome && !quickProfiles.includes(p)) throw new Error("로컬 키를 사용할 수 없는 주소입니다.");
	const auth = localKeyHome
		? {
				name: services.get(p.id)!,
				resolve: async () => ({ auth: { apiKey: privateKey(keyPath(localKeyHome, p.id)) } }),
			}
		: linked
			? { name: "OpenGateway", resolve: async () => ({ auth: { apiKey: privateKey(gatewayPath()) } }) }
			: p.keyEnv
				? envApiKeyAuth(p.id, [p.keyEnv])
				: { name: "Loopback", resolve: async () => ({ auth: { apiKey: "abyss-local" } }) };
	return createProvider({
		id: p.id,
		api,
		auth: { apiKey: auth },
		models: [
			{
				provider: p.id,
				id: m.id,
				name: m.id,
				api: p.api,
				baseUrl: p.baseUrl,
				reasoning: m.reasoning ?? false,
				input: ["text"],
				contextWindow: m.contextWindow,
				maxTokens: m.maxTokens,
				cost: m.usdPerMillion ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			},
		],
	});
}
