import type { AssistantMessageEvent } from "@abyss/providers";
import { estimateTokens, formatElapsedTime, formatTokens } from "./view/chrome/footer.ts";

/** The subset of agent events the Abyss status row reads. Real AgentEvents stay assignable. */
export type AbyssStatusEvent =
	| { type: "turn_start" }
	| { type: "message_end"; message: AbyssStatusMessage }
	| { type: "message_update"; assistantMessageEvent: AssistantMessageEvent }
	| { type: "tool_execution_start"; toolName: string }
	| { type: "tool_execution_end"; toolName: string };

export interface AbyssStatusMessage {
	role: "assistant" | "user" | "toolResult";
	usage?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export type AbyssPhase = "waiting" | "thinking" | "responding" | "tool";

export interface AbyssStatusSnapshot {
	phase: AbyssPhase;
	tool: string | undefined;
	elapsedSeconds: number;
	/** Completed output tokens plus an estimate for the stream currently in flight. */
	outputTokens: number;
	/** Prompt-side tokens of the last completed response, when the provider reported them. */
	inputTokens: number | null;
}

/**
 * Separates an outstanding model request ("waiting") from a reasoning stream
 * ("thinking") and visible output ("responding"). Token counts are estimates
 * while streaming and switch to reported usage when each response ends.
 */
export class AbyssTurnStatus {
	private startedAt: number;
	private completedOutput = 0;
	private streamedChars = 0;
	private inputTokens: number | null = null;
	private phase: AbyssPhase = "waiting";
	private tool: string | undefined;

	private readonly now: () => number;

	constructor(now: () => number = Date.now) {
		this.now = now;
		this.startedAt = this.now();
	}

	onEvent(event: AbyssStatusEvent): void {
		switch (event.type) {
			case "turn_start":
				this.phase = "waiting";
				this.tool = undefined;
				break;
			case "message_update": {
				const update = event.assistantMessageEvent;
				if (update.type === "thinking_start" || update.type === "thinking_delta") {
					if (update.type === "thinking_delta") this.streamedChars += update.delta.length;
					this.phase = "thinking";
				} else if (
					update.type === "text_start" ||
					update.type === "text_delta" ||
					update.type === "toolcall_start" ||
					update.type === "toolcall_delta"
				) {
					if (update.type === "text_delta" || update.type === "toolcall_delta")
						this.streamedChars += update.delta.length;
					this.phase = "responding";
				}
				break;
			}
			case "message_end": {
				const { message } = event;
				if (message.role !== "assistant") break;
				const usage = message.usage;
				this.completedOutput += usage && usage.output > 0 ? usage.output : estimateTokens(this.streamedChars);
				this.streamedChars = 0;
				if (usage) this.inputTokens = usage.input + usage.cacheRead + usage.cacheWrite;
				this.phase = "waiting";
				break;
			}
			case "tool_execution_start":
				this.phase = "tool";
				this.tool = event.toolName;
				break;
			case "tool_execution_end":
				this.phase = "waiting";
				this.tool = undefined;
				break;
		}
	}

	snapshot(): AbyssStatusSnapshot {
		return {
			phase: this.phase,
			tool: this.tool,
			elapsedSeconds: Math.max(0, Math.floor((this.now() - this.startedAt) / 1000)),
			outputTokens: this.completedOutput + estimateTokens(this.streamedChars),
			inputTokens: this.inputTokens,
		};
	}
}

const PHASE_LABELS: Record<AbyssPhase, string> = {
	waiting: "응답 대기 중…",
	thinking: "추론 중…",
	responding: "답변 작성 중…",
	tool: "도구 실행 중…",
};

export function formatAbyssStatus(status: AbyssStatusSnapshot): string {
	const label = status.phase === "tool" && status.tool ? `${status.tool} 실행 중…` : PHASE_LABELS[status.phase];
	const parts = [label, formatElapsedTime(status.elapsedSeconds), `↓ ${formatTokens(status.outputTokens)} 토큰`];
	if (status.inputTokens !== null) parts.push(`↑ ${formatTokens(status.inputTokens)}`);
	parts.push("Esc 중단");
	return parts.join(" · ");
}
