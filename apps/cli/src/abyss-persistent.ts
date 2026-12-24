import type { AgentMessage } from "@abyss/agent-core";
import type { AgentSession, CustomMessage, SessionManager } from "@abyss/coding-agent";

export const PERSISTENT_CUSTOM_TYPE = "abyss.persistent";
export const PERSISTENT_REMINDER_TYPE = "abyss.persistent.reminder";
export const PERSISTENT_BUDGET_MS = 86_400_000;
export const PERSISTENT_RENEWAL_MS = 43_200_000;
export const PERSISTENT_CLOCK_MS = 1_000;
export const PERSISTENT_INSTRUCTIONS = `<persistent_mode>
Persistent mode is active until a later update disables it. Follow the user's goals through to a verified result. Respect explicit time limits, scope, pauses and stop requests.
Before finishing, consider what you would do if the user said "keep going". If another in-scope step would materially improve or verify the result, do it now. Try another approach when blocked. Share progress on long tasks. Finish when the goal is met or you need the user's help; do not invent busywork.
</persistent_mode>`;
export const PERSISTENT_BUDGET = `# Instructions

Be extremely persistent. Use your 24-hour time budget fully to produce the best answer you can. Keep improving and verifying your work before submitting your final answer.

Before ending your turn, ask yourself what you would do next if the user simply replied “keep going.” If that would meaningfully improve, complete, or verify the requested result and is within scope, do it now and reassess.

You will be given a deadline to complete your task. Make sure to be as thorough as possible within that time budget.`;
export const PERSISTENT_DEACTIVATED = "The previous reasoning budget and deadline no longer apply.";

export interface PersistentBudget {
	deadline: number;
	renewed: number;
}

export interface PersistentState {
	enabled: boolean;
	budget?: PersistentBudget;
	clock?: number;
	deactivated?: boolean;
}

interface AnchorState {
	clock: number;
	budget?: PersistentBudget;
}

interface Anchor {
	index: number;
	role: string;
	timestamp: number;
	message: AgentMessage;
	state: AnchorState;
}

export function formatUtc(ms: number): string {
	return `${new Date(ms).toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

function parseBudget(value: unknown): PersistentBudget | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	if (!("deadline" in value) || !("renewed" in value)) return undefined;
	const { deadline, renewed } = value;
	if (typeof deadline !== "number" || !Number.isFinite(deadline)) return undefined;
	if (typeof renewed !== "number" || !Number.isFinite(renewed)) return undefined;
	return { deadline, renewed };
}

function parsePersistentState(value: unknown): PersistentState | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const record = value as Record<string, unknown>;
	if (typeof record.enabled !== "boolean") return undefined;
	const state: PersistentState = { enabled: record.enabled };
	if (record.budget !== undefined) {
		const budget = parseBudget(record.budget);
		if (!budget) return undefined;
		state.budget = budget;
	}
	if (record.clock !== undefined) {
		if (typeof record.clock !== "number" || !Number.isFinite(record.clock)) return undefined;
		state.clock = record.clock;
	}
	if (record.deactivated !== undefined) {
		if (typeof record.deactivated !== "boolean") return undefined;
		state.deactivated = record.deactivated;
	}
	return state;
}

export function readPersistentState(manager: SessionManager): PersistentState {
	const branch = manager.getBranch();
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry.type !== "custom" || entry.customType !== PERSISTENT_CUSTOM_TYPE) continue;
		return parsePersistentState(entry.data) ?? { enabled: false };
	}
	return { enabled: false };
}

export function isPersistentEnabled(manager: SessionManager): boolean {
	return readPersistentState(manager).enabled;
}

export function setPersistentEnabled(manager: SessionManager, enabled: boolean): PersistentState {
	const prior = readPersistentState(manager);
	const clock = prior.clock !== undefined ? { clock: prior.clock } : {};
	const next: PersistentState = enabled
		? { enabled: true, ...(prior.budget ? { budget: prior.budget } : {}), ...clock }
		: prior.budget
			? { enabled: false, ...clock, deactivated: true }
			: { enabled: false, ...clock };
	if (prior.enabled !== enabled || next.deactivated !== prior.deactivated) {
		manager.appendCustomEntry(PERSISTENT_CUSTOM_TYPE, next);
	}
	return next;
}

export function describePersistent(state: PersistentState, _now = Date.now()): string {
	if (!state.enabled) return "꺼짐";
	return state.budget ? `켜짐 · 마감 ${formatUtc(state.budget.deadline)}` : "켜짐 · 24시간 예산";
}

function reminder(content: string, timestamp: number): CustomMessage {
	return {
		role: "custom",
		customType: PERSISTENT_REMINDER_TYPE,
		content,
		display: false,
		timestamp,
	};
}

export function createPersistentContextTransform(
	manager: SessionManager,
	options?: { now?: () => number; isCompacting?: () => boolean },
): (messages: AgentMessage[]) => AgentMessage[] {
	const anchors: Anchor[] = [];
	const clockNow = options?.now ?? Date.now;

	return (messages: AgentMessage[]): AgentMessage[] => {
		if (options?.isCompacting?.()) return messages;

		for (let index = anchors.length - 1; index >= 0; index--) {
			const anchor = anchors[index];
			const prior = anchor.index > 0 ? messages[anchor.index - 1] : undefined;
			const valid =
				anchor.index >= 0 &&
				anchor.index <= messages.length &&
				(anchor.index === 0 || (prior?.role === anchor.role && prior?.timestamp === anchor.timestamp));
			if (!valid) anchors.splice(index, 1);
		}

		const project = (base: AgentMessage[], extra: AgentMessage[] = []): AgentMessage[] => {
			if (anchors.length === 0 && extra.length === 0) return base;
			const out: AgentMessage[] = [];
			let next = 0;
			for (let index = 0; index <= base.length; index++) {
				while (next < anchors.length && anchors[next].index === index) {
					out.push(anchors[next].message);
					next++;
				}
				if (index < base.length) out.push(base[index]);
			}
			while (next < anchors.length) {
				out.push(anchors[next].message);
				next++;
			}
			out.push(...extra);
			return out;
		};

		const shown = anchors.at(-1)?.state;
		const durable = readPersistentState(manager);
		const last = messages.at(-1);

		if (!durable.enabled) {
			if (durable.deactivated || shown?.budget) {
				const now = clockNow();
				const clock = shown?.clock ?? durable.clock ?? now;
				anchors.push({
					index: messages.length,
					role: last?.role ?? "",
					timestamp: last?.timestamp ?? 0,
					message: reminder(PERSISTENT_DEACTIVATED, now),
					state: { clock },
				});
				if (durable.deactivated) {
					manager.appendCustomEntry(PERSISTENT_CUSTOM_TYPE, {
						enabled: false,
						...(clock !== undefined ? { clock } : {}),
					});
				}
				return project(messages);
			}
			return project(messages);
		}

		const now = clockNow();
		const isNewTurn = last?.role === "user" && !anchors.some((anchor) => anchor.index === messages.length);
		const lastBudget = isNewTurn ? undefined : (shown?.budget ?? durable.budget);
		const renew = lastBudget === undefined || now - lastBudget.renewed >= PERSISTENT_RENEWAL_MS;
		const renewed = lastBudget !== undefined && !renew ? lastBudget.renewed : now;
		const deadline = lastBudget !== undefined && !renew ? lastBudget.deadline : now + PERSISTENT_BUDGET_MS;
		const full = lastBudget === undefined || shown?.budget === undefined;
		const lastClock = shown?.clock;
		const tick = full || lastClock === undefined || now - lastClock >= PERSISTENT_CLOCK_MS;

		const texts: string[] = [];
		if (full) {
			texts.push(
				`<developer_instructions>${PERSISTENT_BUDGET}</developer_instructions>\n\nThe task deadline is ${formatUtc(deadline)}.`,
			);
		} else if (renew) {
			texts.push(
				`<developer_instructions>The task deadline is ${formatUtc(deadline)}. This replaces the previous task deadline.</developer_instructions>`,
			);
		}
		if (tick) texts.push(`<current_time_reminder>It is ${formatUtc(now)}.</current_time_reminder>`);

		const nextState: AnchorState = {
			clock: tick ? now : (lastClock ?? now),
			budget: { deadline, renewed },
		};
		for (const text of texts) {
			anchors.push({
				index: messages.length,
				role: last?.role ?? "",
				timestamp: last?.timestamp ?? 0,
				message: reminder(text, now),
				state: nextState,
			});
		}
		if (renew) {
			manager.appendCustomEntry(PERSISTENT_CUSTOM_TYPE, {
				enabled: true,
				budget: { deadline, renewed },
				clock: nextState.clock,
			});
		}
		return project(messages);
	};
}

export function attachPersistentReminders(session: AgentSession, manager: SessionManager, now?: () => number): void {
	const prior = session.agent.transformContext;
	const project = createPersistentContextTransform(manager, {
		now,
		isCompacting: () => session.isCompacting,
	});
	session.agent.transformContext = async (raw, signal) => {
		const base = prior ? await prior(raw, signal) : raw;
		return project(base);
	};
}
