import { randomUUID } from "node:crypto";
import type { ModelRequestCompleted, ModelRequestObserver, SessionManager } from "@abyss/coding-agent";
import { Type } from "@abyss/providers";
import { Value } from "typebox/value";
import type { Price } from "./abyss-catalog.ts";

function summarize(request: ModelRequestCompleted, price?: Price, longWrite?: number) {
	const { output, cacheRead, reasoning } = request.usage;
	const simulated = request.api === "faux";
	// Faux estimates writes as part of input and also adds them to totalTokens.
	// Partition its prompt once, allowing for independent rounding of prefix/suffix.
	const cacheWrite = simulated ? Math.min(request.usage.input, request.usage.cacheWrite) : request.usage.cacheWrite;
	const input = simulated ? request.usage.input - cacheWrite : request.usage.input;
	const totalTokens = simulated ? input + output + cacheRead + cacheWrite : request.usage.totalTokens;
	const valid =
		[input, output, cacheRead, cacheWrite, totalTokens, reasoning ?? 0, longWrite ?? 0].every(
			(n) => Number.isSafeInteger(n) && n >= 0,
		) &&
		(reasoning ?? 0) <= output &&
		(longWrite ?? 0) <= cacheWrite &&
		totalTokens === input + output + cacheRead + cacheWrite;
	// Adapters initialize absent usage to all zeros. It cannot establish a free request.
	const tokens =
		valid && totalTokens > 0
			? {
					input,
					output,
					cacheRead,
					cacheWrite,
					cacheWrite1h: longWrite ?? null,
					reasoning: reasoning || null,
					totalTokens,
				}
			: null;
	const status = !valid
		? "invalid"
		: !tokens
			? "missing"
			: request.stopReason === "aborted" ||
					request.stopReason === "error" ||
					request.outcome !== "ok" ||
					!output ||
					!(input + cacheRead + cacheWrite)
				? "partial"
				: "normalized";
	const splitKnown = request.api !== "anthropic-messages" || !cacheWrite || longWrite !== undefined;
	const canPrice = price && status === "normalized" && splitKnown && (!longWrite || price.cacheWrite1h !== undefined);
	const usd = canPrice
		? (input * price.input +
				output * price.output +
				cacheRead * price.cacheRead +
				(cacheWrite - (longWrite ?? 0)) * price.cacheWrite +
				(longWrite ?? 0) * (price.cacheWrite1h ?? 0)) /
			1e6
		: null;
	return {
		status,
		tokenSource: !tokens ? "unknown" : simulated ? "estimated" : "adapter-normalized",
		api: request.api,
		tokens,
		usd,
		costSource: usd === null ? "unknown" : "catalog-estimate",
		priceVersion: price?.version ?? null,
		startedAt: request.startedAt,
		durationMs: request.durationMs,
		ttftMs: request.ttftMs,
		httpStatus: simulated ? null : request.statusCode || null,
		stopReason: request.stopReason,
		outcome: request.outcome,
	};
}

export function observeTurn(
	manager: SessionManager,
	model: string,
	price?: Price,
	purpose: "turn" | "compaction" | "prediction" | "subagent" = "turn",
) {
	const runId = randomUUID();
	// The shared loop serializes model requests for a turn. A request may span several HTTP responses.
	const requests: ModelRequestCompleted[] = [];
	const transports: number[][] = [];

	function wrapFetch(fetch: typeof globalThis.fetch): typeof globalThis.fetch {
		// SDKs can reject an HTTP failure before their onResponse hook runs.
		const statuses: number[] = [];
		transports.push(statuses);
		return async (input, init) => {
			const response = await fetch(input, { ...init, redirect: "error" });
			statuses.push(response.status);
			return response;
		};
	}
	const observer: ModelRequestObserver = {
		onRequestCompleted(request) {
			const statusCode = transports[requests.length]?.at(-1) ?? request.statusCode;
			requests.push({ ...request, statusCode, outcome: statusCode >= 400 ? "http_error" : request.outcome });
		},
	};
	function finish() {
		const attempts = requests.map((request, i) => ({
			httpResponses: transports[i] ?? [],
			attemptId: `${runId}/${i + 1}`,
			...summarize(
				request,
				price,
				"cacheWrite1h" in request.usage && typeof request.usage.cacheWrite1h === "number"
					? request.usage.cacheWrite1h
					: undefined,
			),
		}));
		const complete = attempts.length > 0 && attempts.every((a) => a.status === "normalized");
		const report = {
			schemaVersion: 1,
			purpose,
			sessionId: manager.getSessionId(),
			runId,
			model,
			attempts,
			totalTokens: complete ? attempts.reduce((n, a) => n + (a.tokens?.totalTokens ?? 0), 0) : null,
			estimatedUsd:
				complete && attempts.every((a) => a.usd !== null) ? attempts.reduce((n, a) => n + (a.usd ?? 0), 0) : null,
		};
		manager.appendCustomEntry("abyss.usage.v1", report);
		return report;
	}
	return { observer, wrapFetch, finish, hasRequests: () => requests.length > 0 };
}

const summarySchema = Type.Object({
	schemaVersion: Type.Literal(1),
	purpose: Type.Optional(
		Type.Union([
			Type.Literal("turn"),
			Type.Literal("compaction"),
			Type.Literal("prediction"),
			Type.Literal("subagent"),
		]),
	),
	sessionId: Type.String(),
	runId: Type.String(),
	totalTokens: Type.Union([Type.Null(), Type.Integer({ minimum: 0 })]),
	estimatedUsd: Type.Union([Type.Null(), Type.Number({ minimum: 0 })]),
	attempts: Type.Array(
		Type.Object({
			status: Type.Optional(Type.String()),
			tokens: Type.Union([
				Type.Null(),
				Type.Object({
					input: Type.Integer({ minimum: 0 }),
					output: Type.Integer({ minimum: 0 }),
					cacheRead: Type.Integer({ minimum: 0 }),
					cacheWrite: Type.Integer({ minimum: 0 }),
				}),
			]),
		}),
	),
});

// Project only known numeric fields. Never print arbitrary persisted extension data.
export function sessionUsage(manager: SessionManager) {
	const sessionId = manager.getSessionId();
	const seen = new Set<string>();
	let estimatedUsd: number | null = 0;
	let totalTokens: number | null = 0;
	const observed = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	let attempts = 0;
	const auxiliary = {
		compaction: { requests: 0, knownTokens: 0, unknown: 0 },
		prediction: { requests: 0, knownTokens: 0, unknown: 0 },
		subagent: { requests: 0, knownTokens: 0, unknown: 0 },
	};
	let measured = 0;
	let recordedTurns = 0;
	for (const entry of manager.getBranch()) {
		if (entry.type !== "custom" || entry.customType !== "abyss.usage.v1") continue;
		const row = entry.data;
		if (!Value.Check(summarySchema, row) || row.sessionId !== sessionId || seen.has(row.runId))
			throw new Error("사용량 기록이 중복되었거나 올바르지 않습니다.");
		seen.add(row.runId);
		if (row.purpose && row.purpose !== "turn") {
			const group = auxiliary[row.purpose];
			group.requests += row.attempts.length;
			for (const { tokens, status } of row.attempts) {
				if (!tokens || (status && status !== "normalized") || (!status && row.totalTokens === null))
					group.unknown++;
				else group.knownTokens += tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
			}
		} else recordedTurns++;
		estimatedUsd = estimatedUsd === null || row.estimatedUsd === null ? null : estimatedUsd + row.estimatedUsd;
		totalTokens = totalTokens === null || row.totalTokens === null ? null : totalTokens + row.totalTokens;
		for (const { tokens } of row.attempts) {
			attempts++;
			if (tokens) {
				measured++;
				observed.input += tokens.input;
				observed.output += tokens.output;
				observed.cacheRead += tokens.cacheRead;
				observed.cacheWrite += tokens.cacheWrite;
			}
		}
	}
	return {
		sessionId,
		recordedTurns,
		auxiliary,
		attempts,
		observed: measured ? observed : null,
		totalTokens: seen.size ? totalTokens : null,
		estimatedUsd: seen.size ? estimatedUsd : null,
	};
}
