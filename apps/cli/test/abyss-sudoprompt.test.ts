import { mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultResponseGuidance, defaultSudoPromptTemplate } from "../src/abyss-guidelines.ts";
import { createInteractiveHost } from "../src/abyss-interactive.ts";
import { createAbyssSession } from "../src/abyss-runtime.ts";
import {
	loadSudoPrompt,
	resetSudoPrompt,
	runSudoPromptDialog,
	saveSudoPrompt,
	setSudoPromptMode,
	sudoPromptFilePath,
} from "../src/abyss-sudoprompt.ts";

let home: string;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "abyss-sudoprompt-"));
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.stubEnv("ABYSS_HOME", home);
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});

it("saves, loads, toggles mode, resets, and enforces 0600 permissions and symlink/size guards", () => {
	expect(loadSudoPrompt(home)).toMatchObject({
		active: false,
		mode: "append",
		source: "default",
		text: defaultResponseGuidance,
	});

	const saved = saveSudoPrompt("Always verify every hypothesis.", "replace", home);
	expect(saved).toMatchObject({ active: true, mode: "replace", source: "saved" });
	expect(statSync(sudoPromptFilePath(home)).mode & 0o777).toBe(0o600);
	expect(loadSudoPrompt(home).text).toBe("Always verify every hypothesis.");

	const toggled = setSudoPromptMode("append", home);
	expect(toggled).toMatchObject({ active: true, mode: "append", text: "Always verify every hypothesis." });

	const reset = resetSudoPrompt(home);
	expect(reset).toMatchObject({ active: false, source: "default" });

	const target = join(home, "real.md");
	const link = join(home, "link.md");
	writeFileSync(target, "secret");
	symlinkSync(target, link);
	expect(() => loadSudoPrompt(home, { file: link })).toThrow("심볼릭 링크");

	const huge = join(home, "huge.md");
	writeFileSync(huge, "a".repeat(131073));
	expect(() => loadSudoPrompt(home, { file: huge })).toThrow("128 KiB");
});

it("prefills the default template in /sudoprompt edit and supports external editor, mode switch, show, and reset", async () => {
	let receivedPrefill = "";
	const dialogs = {
		select: vi.fn(async (_title: string, items: string[]) => items[0]),
		editor: vi.fn(async (_title: string, prefill: string) => {
			receivedPrefill = prefill;
			return "Custom inline system prompt";
		}),
		external: vi.fn(async () => "Custom external system prompt"),
	};

	const first = await runSudoPromptDialog(dialogs, home);
	expect(receivedPrefill).toBe(defaultSudoPromptTemplate);
	expect(first.changed).toBe(true);
	expect(loadSudoPrompt(home).text).toBe("Custom inline system prompt");

	const ext = await runSudoPromptDialog(dialogs, home, "external");
	expect(ext.changed).toBe(true);
	expect(loadSudoPrompt(home).text).toBe("Custom external system prompt");

	const rep = await runSudoPromptDialog(dialogs, home, "replace");
	expect(rep.changed).toBe(true);
	expect(loadSudoPrompt(home).mode).toBe("replace");

	const shown = await runSudoPromptDialog(dialogs, home, "show");
	expect(shown.changed).toBe(false);
	expect(shown.preview).toBe("Custom external system prompt");

	const cleared = await runSudoPromptDialog(dialogs, home, "reset");
	expect(cleared.changed).toBe(true);
	expect(loadSudoPrompt(home).active).toBe(false);
});

it("hot-rebinds the live interactive session on /sudoprompt replace, append, and reset without losing history", async () => {
	const manager = createAbyssSession(home);
	manager.persistNewSessionHeader();
	const { controls, host, dispose } = await createInteractiveHost(manager, "faux/faux-1", null);
	try {
		await host.session.prompt("before sudoprompt");
		const initialPrompt = host.session.systemPrompt;
		expect(initialPrompt).toContain(defaultResponseGuidance);

		await controls.sudoPrompt!.manage(
			{
				select: async () => undefined,
				editor: async () => "APPENDED_CUSTOM_RULE_XYZ",
				external: async () => undefined,
			},
			"edit",
		);
		expect(host.session.systemPrompt).toContain("APPENDED_CUSTOM_RULE_XYZ");
		expect(host.session.systemPrompt).toContain(defaultResponseGuidance);
		expect(JSON.stringify(host.session.messages)).toContain("before sudoprompt");

		await controls.sudoPrompt!.manage(
			{
				select: async () => undefined,
				editor: async () => undefined,
				external: async () => undefined,
			},
			"replace",
		);
		expect(host.session.systemPrompt).toContain("APPENDED_CUSTOM_RULE_XYZ");
		expect(host.session.systemPrompt).not.toContain(defaultResponseGuidance);
		expect(host.session.sessionManager.getSessionId()).toBe(manager.getSessionId());

		await controls.sudoPrompt!.manage(
			{
				select: async () => undefined,
				editor: async () => undefined,
				external: async () => undefined,
			},
			"reset",
		);
		expect(host.session.systemPrompt).not.toContain("APPENDED_CUSTOM_RULE_XYZ");
		expect(host.session.systemPrompt).toContain(defaultResponseGuidance);
	} finally {
		await dispose();
	}
});
