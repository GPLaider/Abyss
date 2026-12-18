import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initTheme, SessionManager } from "@abyss/coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { catalog, quickChoices, saveQuickKey } from "../src/abyss-catalog.ts";
import { createInteractiveHost } from "../src/abyss-interactive.ts";
import { pickModel } from "../src/abyss-picker.ts";
import { createAbyssSession, savedModel } from "../src/abyss-runtime.ts";
import { ExtensionInputComponent } from "../src/ui/view/dialogs/extension-input.ts";

let home: string;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "abyss-picker-"));
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.stubEnv("ABYSS_HOME", home);
	vi.stubEnv("ABYSS_OPENGATEWAY", "1");
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => {
			const chunk = {
				id: "r",
				model: "mock",
				choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
				usage: { prompt_tokens: 20, completion_tokens: 3 },
			};
			return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
				headers: { "Content-Type": "text/event-stream" },
			});
		}),
	);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});

it("masks typed and pasted keys in the native input and cancels without saving", async () => {
	initTheme("dark");
	const input = new ExtensionInputComponent("API", undefined, vi.fn(), vi.fn(), {
		presentation: "step",
		secret: true,
	});
	input.handleInput("\x1b[200~fixture-only\x1b[201~");
	for (const width of [6, 40, 120]) expect(input.render(width).join("")).not.toContain("fixture");
	expect(input.render(80).join("")).toContain("••••");
	input.dispose();
	const select = vi.fn(async (_: string, items: string[]) => items[0]);
	expect(await pickModel({ select, secret: async () => undefined }, "", "add")).toBeUndefined();
	expect(select.mock.calls[0]![1]).toHaveLength(6);
	expect(quickChoices().every((p) => !p.ready)).toBe(true);
	expect(fetch).not.toHaveBeenCalled();
});

it("rejects arbitrary services and never redirects a saved key to a custom profile", () => {
	expect(() => saveQuickKey("../wrong", "fixture")).toThrow();
	expect(() => saveQuickKey("openrouter", "a\nb")).toThrow();
	saveQuickKey("deepseek", "fixture");
	writeFileSync(
		join(home, "providers.json"),
		JSON.stringify({
			profiles: [
				{
					id: "deepseek",
					enabled: true,
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:9999",
					models: [{ id: "deepseek-flash", contextWindow: 123, maxTokens: 12 }],
				},
			],
		}),
	);
	expect(quickChoices()[0]).toMatchObject({ managed: true, models: [] });
	expect(catalog().models.get("deepseek/deepseek-flash")?.localKeyHome).toBeUndefined();
	expect(() => saveQuickKey("deepseek", "fixture")).toThrow();
});

it("switches across preset providers in one session, persists the model and sends only to the selected origin", async () => {
	const manager = createAbyssSession(home);
	const file = manager.persistNewSessionHeader()!;
	const { controls, host, dispose } = await createInteractiveHost(manager, "faux/faux-1", null);
	try {
		await host.session.prompt("offline");
		const calls = vi.mocked(fetch);
		const endpoints = [
			["DeepSeek", "deepseek", "https://api.deepseek.com"],
			["OpenRouter", "openrouter", "https://openrouter.ai/api/v1"],
			["OpenGateway", "opengateway", "https://apis.opengateway.ai/v1"],
			["xAI", "xai", "https://api.x.ai/v1"],
		] as const;
		for (const [name, id, base] of endpoints) {
			const value = await controls.models!.pick(
				{
					select: async (_, items) => items.find((item) => item.startsWith(`+ ${name}`)) ?? items[0],
					secret: async () => `fixture-${id}`,
				},
				"add",
			);
			expect(value).toMatch(new RegExp(`^${id}/`));
			expect(catalog().defaultModel).toBe(value);
			expect(host.session.model?.provider).toBe(id);
			expect(host.session.sessionManager.getSessionId()).toBe(manager.getSessionId());
			expect(JSON.stringify(host.session.messages)).toContain("offline");
			expect(savedModel(SessionManager.open(file), catalog())).toBe(value);
			expect(statSync(join(home, "keys", `${id}.key`)).mode & 0o777).toBe(0o600);
			expect(calls).not.toHaveBeenCalled();
			await host.session.prompt("test");
			expect(calls).toHaveBeenCalledTimes(1);
			const [url, init] = calls.mock.calls[0]!;
			const request = new Request(url, init);
			expect(request.url).toBe(`${base}/chat/completions`);
			expect(request.headers.get("authorization")).toBe(`Bearer fixture-${id}`);
			expect(await request.json()).toMatchObject({ model: value!.slice(id.length + 1) });
			expect(readFileSync(file, "utf8")).not.toContain("fixture-");
			expect(readFileSync(join(home, "quick-model.json"), "utf8")).not.toContain("fixture-");
			calls.mockClear();
		}
		expect(controls.models!.refs().length).toBeGreaterThanOrEqual(10);
	} finally {
		await dispose();
	}
});

it("supports adding custom model IDs on preset providers and adding a local OpenAI-compatible endpoint", async () => {
	const inputs = ["my-custom/model-v2"];
	const customRef = await pickModel(
		{
			select: async (_, items) =>
				items.find((i) => i.startsWith("+ OpenRouter")) ?? items.find((i) => i.includes("직접 입력")) ?? items[0],
			secret: async () => "fixture-or-key",
			input: async () => inputs.shift(),
		},
		"",
		"connect",
		home,
	);
	expect(customRef).toBe("openrouter/my-custom/model-v2");
	expect(catalog(home).models.has("openrouter/my-custom/model-v2")).toBe(true);

	const wizardInputs = ["http://127.0.0.1:11434/v1", "ollama", "qwen2.5-coder:32b"];
	const localRef = await pickModel(
		{
			select: async (_, items) => items.find((i) => i.includes("커스텀 엔드포인트")) ?? items[0],
			secret: async () => undefined,
			input: async () => wizardInputs.shift(),
		},
		"",
		"connect",
		home,
	);
	expect(localRef).toBe("ollama/qwen2.5-coder:32b");
	expect(catalog(home).models.has("ollama/qwen2.5-coder:32b")).toBe(true);
});

it("handles /model add through the full UI and rebinds the current session without a restart", async () => {
	const { ProcessTerminal, TuiMainScreen } = await import("@abyss/pi-tui");
	const { InteractiveMode } = await import("../src/ui/index.ts");
	const manager = createAbyssSession(home);
	const file = manager.persistNewSessionHeader()!;
	const { controls, host, dispose } = await createInteractiveHost(manager, "faux/faux-1", null);
	vi.spyOn(TuiMainScreen.prototype, "requestRender").mockImplementation(() => {});
	vi.spyOn(TuiMainScreen.prototype, "start").mockImplementation(() => {});
	vi.spyOn(TuiMainScreen.prototype, "renderNow").mockImplementation(() => {});
	vi.spyOn(ProcessTerminal.prototype, "setTitle").mockImplementation(() => {});
	vi.spyOn(ProcessTerminal.prototype, "write").mockImplementation(() => {});
	const ui = new InteractiveMode(
		host,
		{
			tuiMode: "regular",
			tuiStyle: "step",
			skipManagedTools: true,
			showChangelog: false,
			disableBackgroundServices: true,
		},
		controls,
	);
	try {
		await ui.init();
		const focus = () => ui.renderer.getFocusedComponent();
		const frame = () => focus()?.render(120).join("\n");
		const action = ui.defaultEditor.onSubmit?.("/model add");
		await vi.waitFor(() => expect(frame()).toContain("OpenRouter"));
		expect(frame()).toContain("선택");
		expect(frame()).not.toMatch(/navigate|select|cancel/i);
		focus()?.handleInput?.("\r");
		await vi.waitFor(() => expect(frame()).toContain("deepseek-flash"));
		focus()?.handleInput?.("\r");
		await vi.waitFor(() => expect(focus()).toBeInstanceOf(ExtensionInputComponent));
		focus()?.handleInput?.("\x1b[200~fixture-private\x1b[201~");
		expect(frame()).not.toContain("fixture-private");
		expect(frame()).toContain("••••");
		focus()?.handleInput?.("\r");
		await action;
		expect(host.session.model?.provider).toBe("deepseek");
		expect(savedModel(SessionManager.open(file), catalog())).toBe("deepseek/deepseek-flash");
		expect(catalog().defaultModel).toBe("deepseek/deepseek-flash");
		expect(readFileSync(file, "utf8")).not.toContain("fixture-private");
		expect(readFileSync(join(home, "keys", "deepseek.key"), "utf8")).toBe("fixture-private");
	} finally {
		ui.stop();
		await dispose();
	}
});
