import type { Profile } from "./abyss-profiles.ts";

// Explicit bridge to OpenCode's file-backed OpenGateway profile. No arbitrary file/URL pairs.
export const gateway: Profile = {
	id: "opengateway",
	enabled: true,
	api: "openai-completions",
	baseUrl: "https://apis.opengateway.ai/v1",
	models: [
		{
			id: "deepseek/deepseek-v4.1-flash-eco",
			contextWindow: 1000000,
			maxTokens: 131072,
			reasoning: true,
			disablePredictionThinking: true,
		},
		{
			id: "deepseek/deepseek-v4.1-flash-ultrafast",
			contextWindow: 1000000,
			maxTokens: 131072,
			reasoning: true,
			disablePredictionThinking: true,
		},
		{ id: "amazon/ergo-1.0-ultrafast", contextWindow: 1000000, maxTokens: 65536 },
		{
			id: "deepseek/deepseek-v4.1-flash-santa",
			contextWindow: 1000000,
			maxTokens: 131072,
			reasoning: true,
			disablePredictionThinking: true,
		},
	],
};

const modelDef = (id: string, contextWindow = 128_000, maxTokens = 32_768, reasoning = false) => ({
	id,
	contextWindow,
	maxTokens,
	...(reasoning ? { reasoning: true } : {}),
});

export const quickProfiles: Profile[] = [
	{
		id: "deepseek",
		enabled: true,
		api: "openai-completions",
		baseUrl: "https://api.deepseek.com",
		models: [
			modelDef("deepseek-flash", 1_000_000, 131_072),
			modelDef("deepseek-v4-pro", 1_000_000, 131_072, true),
			modelDef("deepseek-chat", 128_000, 8_192),
			modelDef("deepseek-reasoner", 128_000, 65_536, true),
		],
	},
	{
		id: "openai",
		enabled: true,
		api: "openai-responses",
		baseUrl: "https://api.openai.com/v1",
		models: [
			modelDef("gpt-5.4", 400_000, 128_000, true),
			modelDef("gpt-5.4-mini", 400_000, 128_000, true),
			modelDef("o3", 200_000, 100_000, true),
			modelDef("gpt-4.1", 1_047_576, 32_768),
		],
	},
	{
		id: "anthropic",
		enabled: true,
		api: "anthropic-messages",
		baseUrl: "https://api.anthropic.com",
		models: [
			modelDef("claude-sonnet-4-6", 200_000, 64_000, true),
			modelDef("claude-opus-4-6", 200_000, 64_000, true),
			modelDef("claude-haiku-4-5", 200_000, 64_000),
		],
	},
	{
		id: "openrouter",
		enabled: true,
		api: "openai-completions",
		baseUrl: "https://openrouter.ai/api/v1",
		models: [
			modelDef("deepseek/deepseek-v4.1-flash-1214", 1_000_000, 131_072),
			modelDef("deepseek/deepseek-v4-pro", 1_000_000, 131_072, true),
			modelDef("anthropic/claude-sonnet-4.6", 200_000, 64_000, true),
			modelDef("openai/gpt-5.4", 400_000, 128_000, true),
		],
	},
	{
		id: "xai",
		enabled: true,
		api: "openai-completions",
		baseUrl: "https://api.x.ai/v1",
		models: [modelDef("grok-4", 256_000, 65_536, true), modelDef("grok-3-mini", 131_072, 32_768, true)],
	},
	gateway,
];

export const services = new Map([
	["deepseek", "DeepSeek"],
	["openai", "OpenAI"],
	["anthropic", "Anthropic"],
	["openrouter", "OpenRouter"],
	["xai", "xAI"],
	["opengateway", "OpenGateway"],
]);
