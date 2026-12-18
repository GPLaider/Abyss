import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getEditorTheme, initTheme, SessionManager } from "@abyss/coding-agent";
import { ProcessTerminal, TuiMainScreen, visibleWidth } from "@abyss/pi-tui";
import { expect, it, vi } from "vitest";
import { catalog } from "../src/abyss-catalog.ts";
import { cleanSuggestion } from "../src/abyss-interactive.ts";
import { auxiliaryRequest } from "../src/abyss-runtime.ts";
import { sessionUsage } from "../src/abyss-usage.ts";
import { AbyssEditor } from "../src/ui/abyss-chat.ts";

it("keeps the suggestion out of input and history until accepted and requires separate submit", () => {
	initTheme("dark");
	const editor = new AbyssEditor(new TuiMainScreen(new ProcessTerminal()), getEditorTheme());
	const submitted: string[] = [];
	editor.onSubmit = (text) => submitted.push(text);
	editor.suggestion = "이어 테스트해줘";
	expect(editor.getText()).toBe("");
	for (const width of [1, 12, 30]) expect(visibleWidth(editor.render(width)[1]!)).toBeLessThanOrEqual(width);
	editor.handleInput("\t");
	expect(editor.getText()).toBe("이어 테스트해줘");
	expect(submitted).toEqual([]);
	editor.handleInput("\r");
	expect(submitted).toEqual(["이어 테스트해줘"]);
	editor.suggestion = "discard";
	editor.handleInput("\x1b");
	expect(editor.suggestion).toBe("");
	editor.suggestion = "ignore";
	editor.handleInput("k");
	expect(editor.getText()).toBe("k");
	expect(editor.suggestion).toBe("");
	for (const text of ["NONE", "/exit", "!cmd", "one\ntwo", "\x1b[32m", "ab\u202ecd", "a".repeat(181)])
		expect(cleanSuggestion(text)).toBe("");
});

it("resolves the private OpenGateway file only on dispatch and accounts for a tool-free prediction", async () => {
	const home = mkdtempSync(join(tmpdir(), "abyss-gateway-"));
	try {
		vi.stubEnv("HOME", home);
		vi.stubEnv("USERPROFILE", home);
		vi.stubEnv("ABYSS_HOME", home);
		vi.stubEnv("ABYSS_OPENGATEWAY", "1");
		const choices = catalog();
		expect(choices.defaultModel).toBe("faux/faux-1");
		expect([...choices.models.keys()].some((ref) => ref.endsWith("flash-eco"))).toBe(true);
		const id = choices.predictionModel!;
		expect(id).toContain("flash-ultrafast");
		const manager = SessionManager.inMemory(home);
		const dir = join(home, ".config", "opencode");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "opengateway.key"), "fixture-only\n", { mode: 0o600 });
		let request: Request | undefined;
		vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			request = new Request(input, init);
			const chunk = {
				id: "mock",
				model: "demo",
				choices: [{ index: 0, delta: { role: "assistant", content: "계속해" }, finish_reason: "stop" }],
				usage: { prompt_tokens: 20, completion_tokens: 3 },
			};
			return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
				headers: { "Content-Type": "text/event-stream" },
			});
		});
		const result = await auxiliaryRequest(manager, choices, id, "prediction", "[]", new AbortController().signal);
		expect(result).toBe("계속해");
		expect(request?.url).toBe("https://apis.opengateway.ai/v1/chat/completions");
		expect(request?.redirect).toBe("error");
		expect(request?.headers.get("authorization")).toBe("Bearer fixture-only");
		const body = await request?.json();
		expect(body).toMatchObject({ thinking: { type: "disabled" } });
		expect(body).not.toHaveProperty("tools");
		expect(JSON.stringify(manager.getBranch())).not.toMatch(/fixture-only|계속해/);
		expect(sessionUsage(manager)).toMatchObject({
			recordedTurns: 0,
			totalTokens: 23,
			estimatedUsd: null,
			auxiliary: { prediction: { requests: 1, knownTokens: 23 } },
		});
	} finally {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		rmSync(home, { recursive: true, force: true });
	}
});

it("preserves the full editor, asks before switching permissions, and accounts for consecutive turns", async () => {
	const home = mkdtempSync(join(tmpdir(), "abyss-ui-"));
	vi.stubEnv("HOME", home);
	vi.stubEnv("ABYSS_HOME", home);
	vi.stubEnv("ABYSS_OPENGATEWAY", "0");
	const { AgentSessionRuntime, KeybindingsManager } = await import("@abyss/coding-agent");
	const { createAbyssTurn } = await import("../src/abyss-runtime.ts");
	const { AbyssControls } = await import("../src/ui/abyss-chat.ts");
	const { InteractiveMode } = await import("../src/ui/index.ts");
	const manager = SessionManager.inMemory(home);
	const first = await createAbyssTurn(manager, "", catalog(), undefined, undefined, "interactive");
	const host = new AgentSessionRuntime(first.session, first.services, async () => {
		throw new Error("unexpected switch");
	});
	const predict = vi.fn(async () => "more");
	const controls = new AbyssControls(false, predict);
	try {
		vi.spyOn(TuiMainScreen.prototype, "requestRender").mockImplementation(() => {});
		vi.spyOn(TuiMainScreen.prototype, "start").mockImplementation(() => {});
		vi.spyOn(TuiMainScreen.prototype, "renderNow").mockImplementation(() => {});
		vi.spyOn(ProcessTerminal.prototype, "setTitle").mockImplementation(() => {});
		vi.spyOn(ProcessTerminal.prototype, "write").mockImplementation(() => {});
		const ui = new InteractiveMode(
			host,
			{
				tuiMode: "regular",
				showChangelog: false,
				tuiStyle: "step",
				disableBackgroundServices: true,
				skipManagedTools: true,
			},
			controls,
		);
		const editor = ui.defaultEditor;
		if (!(editor instanceof AbyssEditor)) throw new Error("Abyss editor missing");
		const confirm = vi.spyOn(ui, "showExtensionConfirm").mockResolvedValue(false);
		await ui.init();
		const keys = new KeybindingsManager({ "app.message.followUp": "ctrl+q" });
		controls.configureKeys(keys);
		expect(keys.getKeys("app.message.followUp")).toEqual(["ctrl+q"]);
		editor.handleInput("\x1b[Z");
		expect(confirm).toHaveBeenCalledOnce();
		await Promise.resolve();
		expect(await controls.approve("write", {})).toBe(false);
		expect(confirm).toHaveBeenCalledTimes(2);
		for (const text of ["one", "two"]) {
			await first.session.prompt(text);
			expect(first.session.messages.at(-1)).toMatchObject({
				role: "assistant",
				content: [expect.objectContaining({ text: expect.stringContaining(text) })],
			});
			await vi.waitFor(() => expect(editor.suggestion).toBe("more"));
			editor.handleInput("\t");
			expect(editor.getText()).toBe("more");
			editor.setText("");
		}
		expect(predict).toHaveBeenCalledTimes(2);
		confirm.mockResolvedValueOnce(true);
		editor.handleInput("\x1b[Z");
		await vi.waitFor(() => expect(controls.permissionLabel()).toBe("YOLO"));
		editor.handleInput("\x1b[Z");
		expect(controls.permissionLabel()).toBe("Ask");
		const streaming = vi.spyOn(first.session, "isStreaming", "get").mockReturnValue(true);
		const submit = vi.spyOn(first.session, "submit").mockResolvedValue(undefined);
		editor.setText("please steer");
		editor.handleInput("\r");
		await vi.waitFor(() =>
			expect(submit).toHaveBeenCalledWith("please steer", expect.objectContaining({ duringRun: "steer" })),
		);
		if (process.platform !== "win32") {
			editor.setText("later");
			editor.handleInput("\x1bq");
			await vi.waitFor(() =>
				expect(submit).toHaveBeenCalledWith("later", expect.objectContaining({ duringRun: "followUp" })),
			);
		}
		const abort = vi.spyOn(first.session.agent, "abort");
		editor.handleInput("\x1b");
		expect(abort).toHaveBeenCalledOnce();
		streaming.mockRestore();
		ui.stop();
		expect(sessionUsage(manager).recordedTurns).toBe(2);
		editor.dispose();
	} finally {
		vi.restoreAllMocks();
		await controls.dispose();
		await host.dispose();
		vi.unstubAllEnvs();
		rmSync(home, { recursive: true, force: true });
	}
});
