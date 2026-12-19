import { type AgentSession, isToolCommandFailure, readCommandExecutionOutcome } from "@abyss/coding-agent";
import { contentText, Type } from "@abyss/providers";
import { Value } from "typebox/value";

const count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const observation = Type.Object({
	runner: Type.Union([Type.Literal("node"), Type.Literal("vitest"), Type.Literal("unittest"), Type.Literal("pytest")]),
	counts: Type.Optional(Type.Object({ total: count, passed: count, failed: count, skipped: count })),
	seed: Type.Optional(Type.String({ pattern: "^[0-9]{1,15}$" })),
	reused: Type.Boolean(),
	observedAt: count,
});

type Message = AgentSession["messages"][number];

/** Project persisted or live results onto the small set of facts suitable for a host. */
export function testObservation(details: unknown) {
	if (!details || typeof details !== "object" || !("execution" in details) || !("verification" in details)) return;
	const execution = readCommandExecutionOutcome(details.execution);
	const data = details.verification;
	if (!execution || !Value.Check(observation, data)) return;
	const { runner, counts, seed, reused, observedAt } = data;
	if (counts && counts.total !== counts.passed + counts.failed + counts.skipped) return;
	const summary = counts && {
		total: counts.total,
		passed: counts.passed,
		failed: counts.failed,
		skipped: counts.skipped,
	};
	return { runner, counts: summary, seed, reused, observedAt, status: execution.status, exitCode: execution.exitCode };
}

function checkTests(text: string, tools: readonly Message[]) {
	const positive = text.replace(/통과(?:하지|한 게 아니|\s*실패)/gu, "");
	const claimed =
		/(?:테스트|검사|검증|tests?)\s*[:·]?\s*(\d{1,9})\s*(?:\/\s*(\d{1,9})|건|개)?\s*(?:전부\s*|모두\s*)?(?:통과|passed)|(?<![\d.,])(\d{1,9})\s*(?:tests? passed|(?:건|개)\s*테스트\s*통과)/iu.exec(
			positive,
		);
	const all =
		/(?:테스트|검사)(?:\s*\d{1,9}\s*(?:건|개))?\s*(?:모두|전부|전체)\s*통과|(?:모든|전체)\s*테스트\s*통과|all tests passed/iu.test(
			positive,
		);
	if (!claimed && !all) return;
	const observed = [];
	let changed = false;
	for (const m of tools) {
		if (m.role !== "toolResult") continue;
		if ((m.toolName === "edit" || m.toolName === "write") && !m.isError) changed = true;
		if (m.toolName !== "bash") continue;
		const facts = testObservation(m.details);
		if (!facts) continue;
		if (!facts.reused) {
			if (changed) observed.length = 0;
			observed.push({ facts, failed: m.isError || isToolCommandFailure(m.details) });
			changed = false;
		}
	}
	const latest = observed.at(-1);
	if (!latest) return "이번 요청에서 통과 건수를 대조할 수 있는 테스트 실행 기록이 없습니다.";
	const { counts, runner, exitCode } = latest.facts;
	if (latest.facts.status === "timed_out") return `최근 ${runner} 실행은 제한 시간을 초과했습니다.`;
	const passed = Number(claimed?.[1] ?? claimed?.[3]);
	const total = claimed?.[2] === undefined ? undefined : Number(claimed[2]);
	if (!all && counts && total === counts.total && passed === counts.passed && passed < total && !changed) return;
	if (latest.failed || counts?.failed)
		return (
			"최근 " +
			runner +
			" 실행은 성공하지 않았습니다. " +
			(exitCode == null
				? "종료 상태를 확인하세요."
				: `종료 코드 ${exitCode}${counts ? ` · 실패 ${counts.failed}건` : ""}`)
		);
	if (changed) return "마지막 테스트 이후 파일이 변경되었습니다. 변경 후 검증 여부를 확인하세요.";
	if (!counts) return `최근 ${runner} 실행에서 테스트 건수를 확인할 수 없습니다.`;
	if (all && (counts.skipped || !counts.passed))
		return `최근 ${runner} 집계는 통과 ${counts.passed}건, 제외 ${counts.skipped}건입니다.`;
	if (!claimed) return;
	if (
		observed.some(
			({ facts, failed }) =>
				!failed &&
				!facts.counts?.failed &&
				facts.counts?.passed === passed &&
				(total === undefined || facts.counts.total === total),
		)
	)
		return;
	// Do not add partial suites, re-runs and different seeds as if they were disjoint.
	return `보고한 통과 건수와 일치하는 단일 실행이 없습니다. 최근 ${runner} 집계는 ${counts.total}건 중 ${counts.passed}건 통과입니다.`;
}

function rounded(value: number, printed: string) {
	return Math.abs(value - Number(printed)) <= 0.5 * 10 ** -(printed.split(".")[1]?.length ?? 0) + 1e-9;
}

const units = new Map<string, number>([
	["ms", 1],
	["밀리초", 1],
	["s", 1000],
	["초", 1000],
	["min", 60000],
	["분", 60000],
	["h", 3600000],
	["시간", 3600000],
] as const);

function conversion(text: string, tools: readonly Message[]) {
	if (!text.includes("=")) return;
	const scales = new Set<number>();
	for (const result of tools) {
		if (
			result.role !== "toolResult" ||
			result.isError ||
			isToolCommandFailure(result.details) ||
			!["read", "bash"].includes(result.toolName)
		)
			continue;
		const body = contentText(result.content).slice(0, 50000);
		for (const m of body.matchAll(/(?<![\d.])1\s*단위\s*=\s*(\d{1,8}(?:\.\d{1,6})?)\s*(분|초|시간)/gu)) {
			const factor = units.get(m[2]);
			if (factor && Number(m[1]) > 0) scales.add(Number(m[1]) * factor);
		}
	}
	for (const match of text.matchAll(
		/(?<![\d.,-])(\d{1,12}(?:\.\d{1,6})?)\s*(ms|s|min|h|밀리초|초|분|시간|단위)\s*=\s*(\d{1,12}(?:\.\d{1,6})?)\s*(ms|s|min|h|밀리초|초|분|시간)(?![a-z/])/gu,
	)) {
		const [, a, from, b, to] = match;
		const left = from === "단위" && scales.size === 1 ? [...scales][0] : units.get(from);
		const right = units.get(to);
		if (left && right && !rounded((Number(a) * left) / right, b))
			return (
				a +
				from +
				"의 환산값은 약 " +
				Number(((Number(a) * left) / right).toPrecision(8)) +
				to +
				"입니다. 단위를 확인하세요."
			);
	}
}

export function verifyReport(messages: readonly Message[], report: string) {
	const text = report.slice(0, 100000).replaceAll("**", "");
	const results: Message[] = [];
	for (let i = messages.length - 1; i >= 0 && results.length < 128; i--) {
		const m = messages[i];
		if (m.role === "user") break;
		if (m.role === "toolResult" && m.toolName !== "count_turns") results.push(m);
	}
	results.reverse();
	if (!results.length) return;
	const notes = [checkTests(text, results), conversion(text, results)];
	for (const m of text.matchAll(
		/(?<![\d./,])(\d{1,10})\s*\/\s*(\d{1,10})\s*\(\s*(\d{1,4}(?:\.\d{1,6})?)\s*%\s*\)/gu,
	)) {
		const ratio = (Number(m[1]) / Number(m[2])) * 100;
		if (!Number.isFinite(ratio) || !rounded(ratio, m[3])) {
			notes.push(
				m[1] +
					"/" +
					m[2] +
					(Number.isFinite(ratio) ? `의 비율은 약 ${Number(ratio.toFixed(4))}%입니다.` : "의 분모가 0입니다."),
			);
			break;
		}
	}
	if (notes.some(Boolean)) return `[검증 메모] ${notes.filter(Boolean).join(" ")}`;
}

export function finalVerification(messages: readonly Message[]) {
	const last = messages.at(-1);
	if (last?.role === "assistant" && last.stopReason === "stop")
		return verifyReport(messages, contentText(last.content));
}

/** Return diagnostics with the existing tool response. Never rewrite a report or trigger another request. */
export function attachReportChecks(session: AgentSession) {
	const prior = session.agent.afterToolCall;
	session.agent.afterToolCall = async (context, signal) => {
		const original = await prior?.(context, signal);
		if ((original?.isError ?? context.isError) || signal?.aborted) return original;
		const { args, toolCall } = context;
		if (
			!args ||
			typeof args !== "object" ||
			!("path" in args) ||
			typeof args.path !== "string" ||
			!/\.(?:md|mdx|txt)$/iu.test(args.path)
		)
			return original;
		let text = "";
		if (toolCall.name === "write" && "content" in args && typeof args.content === "string") text = args.content;
		if (toolCall.name === "edit" && "edits" in args && Array.isArray(args.edits)) {
			for (const edit of args.edits)
				if (edit && typeof edit === "object" && typeof edit.newText === "string") text += `${edit.newText}\n`;
		}
		const note = text && verifyReport(session.messages, text);
		if (!note) return original;
		return { ...original, content: [...(original?.content ?? context.result.content), { type: "text", text: note }] };
	};
}
