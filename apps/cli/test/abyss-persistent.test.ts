import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@abyss/agent-core";
import { SessionManager } from "@abyss/coding-agent";
import { fauxAssistantMessage } from "@abyss/providers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { catalog, fakeId } from "../src/abyss-catalog.ts";
import {
	createPersistentContextTransform,
	describePersistent,
	formatUtc,
	isPersistentEnabled,
	PERSISTENT_BUDGET,
	PERSISTENT_BUDGET_MS,
	PERSISTENT_CLOCK_MS,
	PERSISTENT_CUSTOM_TYPE,
	PERSISTENT_DEACTIVATED,
	PERSISTENT_INSTRUCTIONS,
	PERSISTENT_REMINDER_TYPE,
	PERSISTENT_RENEWAL_MS,
	readPersistentState,
	setPersistentEnabled,
} from "../src/abyss-persistent.ts";
import { createInteractiveHost } from "../src/abyss-interactive.ts";
import { createAbyssSession, createAbyssTurn } from "../src/abyss-runtime.ts";

let home: string;

beforeEach(() => {
	home = realpathSync(mkdtempSync(join(tmpdir(), "abyss-persistent-")));
	for (const key of ["HOME", "USERPROFILE", "ABYSS_HOME"]) vi.stubEnv(key, home);
	vi.stubEnv("ABYSS_OPENGATEWAY", "0");
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});

function user(content: string, timestamp: number): AgentMessage {
	return { role: "user", content, timestamp };
}

function assistant(timestamp: number): AgentMessage {
	return fauxAssistantMessage("ok", { timestamp });
}

function toolResult(timestamp: number): AgentMessage {
	return {
		role: "toolResult",
		toolCallId: "call-1",
		toolName: "count_turns",
		content: [{ type: "text", text: "1" }],
		isError: false,
		timestamp,
	};
}

function compactionSummary(timestamp: number): AgentMessage {
	return { role: "compactionSummary", summary: "previous work", tokensBefore: 100, timestamp };
}

function reminderContents(messages: AgentMessage[]): string[] {
	return reminderMessages(messages).map((message) =>
		typeof message.content === "string" ? message.content : "",
	);
}

function reminderMessages(messages: AgentMessage[]) {
	return messages.filter(
		(message): message is Extract<AgentMessage, { role: "custom" }> =>
			message.role === "custom" && message.customType === PERSISTENT_REMINDER_TYPE,
	);
}

it("persists, toggles, describes, and validates persistent state across reopen", () => {
	const manager = createAbyssSession(home);
	const file = manager.persistNewSessionHeader()!;
	expect(readPersistentState(manager)).toEqual({ enabled: false });
	expect(isPersistentEnabled(manager)).toBe(false);
	expect(describePersistent({ enabled: false })).toBe("꺼짐");

	expect(setPersistentEnabled(manager, true)).toEqual({ enabled: true });
	expect(isPersistentEnabled(manager)).toBe(true);
	expect(setPersistentEnabled(manager, true)).toEqual({ enabled: true });
	expect(
		manager
			.getBranch()
			.filter((entry) => entry.type === "custom" && entry.customType === PERSISTENT_CUSTOM_TYPE),
	).toHaveLength(1);

	const budget = { deadline: 2_000, renewed: 1_000 };
	manager.appendCustomEntry(PERSISTENT_CUSTOM_TYPE, { enabled: true, budget, clock: 1_500 });
	expect(readPersistentState(manager)).toEqual({ enabled: true, budget, clock: 1_500 });
	expect(describePersistent(readPersistentState(manager))).toBe("켜짐 · 마감 1970-01-01 00:00:02 UTC");

	const reopened = SessionManager.open(file);
	expect(readPersistentState(reopened)).toEqual({ enabled: true, budget, clock: 1_500 });
	expect(describePersistent(readPersistentState(reopened))).toBe("켜짐 · 마감 1970-01-01 00:00:02 UTC");

	expect(setPersistentEnabled(reopened, false)).toEqual({ enabled: false, clock: 1_500, deactivated: true });
	expect(readPersistentState(reopened)).toEqual({ enabled: false, clock: 1_500, deactivated: true });
	expect(describePersistent(readPersistentState(reopened))).toBe("꺼짐");
	expect(setPersistentEnabled(reopened, true)).toEqual({ enabled: true, clock: 1_500 });

	const invalid = SessionManager.inMemory(home);
	invalid.appendCustomEntry(PERSISTENT_CUSTOM_TYPE, { enabled: true, budget: { deadline: "bad", renewed: 1 } });
	expect(readPersistentState(invalid)).toEqual({ enabled: false });
});

it("projects cache-stable persistent reminders, renewals, compaction recovery, turns, and deactivation", () => {
	const t0 = 1_700_000_000_000;
	const manager = SessionManager.inMemory(home);
	setPersistentEnabled(manager, true);
	let now = t0;
	const transform = createPersistentContextTransform(manager, { now: () => now });

	// Inactive transform is a no-op that preserves identity.
	const inactiveManager = SessionManager.inMemory(home);
	const inactive = createPersistentContextTransform(inactiveManager, { now: () => now });
	const userOnly = [user("task", 100)];
	expect(inactive(userOnly)).toBe(userOnly);
	expect(readPersistentState(inactiveManager)).toEqual({ enabled: false });

	// First step emits the full budget and the first UTC clock reminder.
	const first = transform(userOnly);
	expect(userOnly).toHaveLength(1);
	expect(first).not.toBe(userOnly);
	expect(first).toHaveLength(3);
	const firstReminders = reminderMessages(first);
	expect(firstReminders).toHaveLength(2);
	expect(firstReminders[0]).toMatchObject({
		role: "custom",
		customType: PERSISTENT_REMINDER_TYPE,
		display: false,
		timestamp: t0,
	});
	const firstTexts = reminderContents(first);
	expect(firstTexts[0]).toContain(PERSISTENT_BUDGET);
	expect(firstTexts[0]).toContain("The task deadline is " + formatUtc(t0 + PERSISTENT_BUDGET_MS) + ".");
	expect(firstTexts[1]).toBe(`<current_time_reminder>It is ${formatUtc(t0)}.</current_time_reminder>`);
	expect(readPersistentState(manager)).toEqual({
		enabled: true,
		budget: { deadline: t0 + PERSISTENT_BUDGET_MS, renewed: t0 },
		clock: t0,
	});

	// Less than one second later: no new reminder, earlier reminder positions stay identical.
	now = t0 + 500;
	const secondStep = [first[0]!, assistant(t0 + 100), toolResult(t0 + 200)];
	const second = transform(secondStep);
	expect(reminderContents(second)).toEqual(firstTexts);
	expect(second).toHaveLength(secondStep.length + 2);
	expect(second[1]).toBe(first[1]);
	expect(second[2]).toBe(first[2]);
	expect(second.slice(3)).toEqual(secondStep.slice(1));

	// After one second: only the time reminder is appended at the end.
	now = t0 + PERSISTENT_CLOCK_MS + 500;
	const thirdStep = [...secondStep, assistant(t0 + 600), toolResult(t0 + 700)];
	const third = transform(thirdStep);
	const thirdTexts = reminderContents(third);
	expect(thirdTexts.slice(0, 2)).toEqual(firstTexts);
	expect(thirdTexts[2]).toBe(`<current_time_reminder>It is ${formatUtc(now)}.</current_time_reminder>`);
	expect(third[1]).toBe(first[1]);
	expect(third[2]).toBe(first[2]);
	expect(third.at(-1)?.role).toBe("custom");

	// After twelve hours: renewal deadline replaces the previous deadline and durable state updates.
	now = t0 + PERSISTENT_RENEWAL_MS + 2_000;
	const fourthStep = [...thirdStep, assistant(t0 + 800), toolResult(t0 + 900)];
	const fourth = transform(fourthStep);
	const fourthTexts = reminderContents(fourth);
	expect(fourthTexts.slice(0, 3)).toEqual(thirdTexts);
	const renewalDeadline = now + PERSISTENT_BUDGET_MS;
	expect(fourthTexts[3]).toBe(
		`<developer_instructions>The task deadline is ${formatUtc(renewalDeadline)}. This replaces the previous task deadline.</developer_instructions>`,
	);
	expect(fourthTexts[4]).toBe(`<current_time_reminder>It is ${formatUtc(now)}.</current_time_reminder>`);
	expect(readPersistentState(manager)).toEqual({
		enabled: true,
		budget: { deadline: renewalDeadline, renewed: now },
		clock: now,
	});

	// Simulated compaction drops all anchors and re-emits the full budget with the carried deadline.
	const priorDeadline = renewalDeadline;
	now += 500;
	const compacted = [compactionSummary(now + 100), assistant(now + 200)];
	const recovered = transform(compacted);
	const recoveredTexts = reminderContents(recovered);
	expect(recoveredTexts).toHaveLength(2);
	expect(recoveredTexts[0]).toContain(PERSISTENT_BUDGET);
	expect(recoveredTexts[0]).toContain("The task deadline is " + formatUtc(priorDeadline) + ".");
	expect(recoveredTexts[1]).toBe(`<current_time_reminder>It is ${formatUtc(now)}.</current_time_reminder>`);
	expect(recovered[0]).toBe(compacted[0]);
	expect(recovered[1]).toBe(compacted[1]);
	expect(readPersistentState(manager).budget?.deadline).toBe(priorDeadline);

	// Deactivation emits the notice once and clears the durable deactivated flag.
	const beforeDisable = readPersistentState(manager);
	setPersistentEnabled(manager, false);
	expect(readPersistentState(manager)).toEqual({
		enabled: false,
		clock: beforeDisable.clock,
		deactivated: true,
	});
	const deactivated = transform(compacted);
	const deactivatedTexts = reminderContents(deactivated);
	expect(deactivatedTexts.filter((text) => text === PERSISTENT_DEACTIVATED)).toHaveLength(1);
	expect(deactivatedTexts.at(-1)).toBe(PERSISTENT_DEACTIVATED);
	expect(readPersistentState(manager)).toEqual({ enabled: false, clock: now });
	const again = transform(compacted);
	expect(reminderContents(again).filter((text) => text === PERSISTENT_DEACTIVATED)).toHaveLength(1);
	expect(readPersistentState(manager)).toEqual({ enabled: false, clock: now });
});

it("resets a fresh 24-hour deadline on a new user turn and skips projection while compacting", () => {
	const t0 = 1_700_000_000_000;
	const manager = SessionManager.inMemory(home);
	setPersistentEnabled(manager, true);
	let now = t0;
	const transform = createPersistentContextTransform(manager, { now: () => now });
	const first = transform([user("first", 1)]);
	expect(reminderContents(first)[0]).toContain(formatUtc(t0 + PERSISTENT_BUDGET_MS));

	now = t0 + 300_000;
	const nextTurn = [user("first", 1), assistant(t0 + 10), user("second", t0 + 20)];
	const second = transform(nextTurn);
	const secondTexts = reminderContents(second);
	const newDeadline = now + PERSISTENT_BUDGET_MS;
	expect(secondTexts.slice(0, 2)).toEqual(reminderContents(first));
	expect(secondTexts[2]).toContain(PERSISTENT_BUDGET);
	expect(secondTexts[2]).toContain(formatUtc(newDeadline));
	expect(secondTexts[3]).toBe(`<current_time_reminder>It is ${formatUtc(now)}.</current_time_reminder>`);
	expect(readPersistentState(manager)).toEqual({
		enabled: true,
		budget: { deadline: newDeadline, renewed: now },
		clock: now,
	});

	const compactingManager = SessionManager.inMemory(home);
	setPersistentEnabled(compactingManager, true);
	let compacting = true;
	const skipped = createPersistentContextTransform(compactingManager, {
		now: () => t0,
		isCompacting: () => compacting,
	});
	const base = [user("task", 5)];
	expect(skipped(base)).toBe(base);
	expect(readPersistentState(compactingManager)).toEqual({ enabled: true });
	compacting = false;
	expect(reminderContents(skipped(base))).toHaveLength(2);
});

it("adds persistent instructions to non-chat system prompts even when a sudo prompt replaces the base", async () => {
	const manager = SessionManager.inMemory(home);
	setPersistentEnabled(manager, true);
	const standalone = await createAbyssTurn(manager, "", catalog(), fakeId, undefined, "standalone");
	try {
		expect(standalone.session.systemPrompt).toContain(PERSISTENT_INSTRUCTIONS);
	} finally {
		standalone.session.dispose();
	}

	const chatManager = SessionManager.inMemory(home);
	setPersistentEnabled(chatManager, true);
	const chat = await createAbyssTurn(chatManager, "", catalog(), fakeId, undefined, "chat");
	try {
		expect(chat.session.systemPrompt).not.toContain(PERSISTENT_INSTRUCTIONS);
	} finally {
		chat.session.dispose();
	}

	const customPrompt = join(home, "custom-system.md");
	writeFileSync(customPrompt, "CUSTOM_SUDO_RULE");
	for (const mode of ["append", "replace"] as const) {
		const sudoManager = SessionManager.inMemory(home);
		setPersistentEnabled(sudoManager, true);
		const result = await createAbyssTurn(
			sudoManager,
			"",
			catalog(),
			fakeId,
			undefined,
			"agent",
			undefined,
			undefined,
			{ file: customPrompt, mode },
		);
		try {
			expect(result.session.systemPrompt).toContain("CUSTOM_SUDO_RULE");
			expect(result.session.systemPrompt).toContain(PERSISTENT_INSTRUCTIONS);
		} finally {
			result.session.dispose();
		}
	}
});

it("toggles persistent mode from the interactive controls and hot-rebinds the session", async () => {
	const manager = createAbyssSession(home);
	manager.persistNewSessionHeader();
	const { controls, host, dispose } = await createInteractiveHost(manager, "faux/faux-1", null);
	try {
		expect(controls.persistent!.enabled()).toBe(false);
		expect(controls.isPersistent()).toBe(false);
		expect(host.session.systemPrompt).not.toContain("<persistent_mode>");

		const beforeEnable = host.session;
		expect(await controls.persistent!.toggle("on")).toContain("Persistent 모드를 켰습니다");
		expect(host.session).not.toBe(beforeEnable);
		expect(controls.persistent!.enabled()).toBe(true);
		expect(controls.isPersistent()).toBe(true);
		expect(host.session.systemPrompt).toContain("<persistent_mode>");

		expect(await controls.persistent!.toggle("status")).toContain("켜짐");

		const beforeDisable = host.session;
		expect(await controls.persistent!.toggle("off")).toContain("Persistent 모드를 껐습니다");
		expect(host.session).not.toBe(beforeDisable);
		expect(controls.persistent!.enabled()).toBe(false);
		expect(controls.isPersistent()).toBe(false);
		expect(host.session.systemPrompt).not.toContain("<persistent_mode>");

		expect(await controls.persistent!.toggle("bogus")).toContain("사용법");
		expect(controls.persistent!.enabled()).toBe(false);
	} finally {
		await dispose();
	}
});
