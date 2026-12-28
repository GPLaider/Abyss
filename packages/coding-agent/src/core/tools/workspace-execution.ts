import { createHash, randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { lstat, mkdir, open, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Type } from "typebox";
import { stripAnsi } from "../../utils/ansi.ts";
import type { ToolDefinition } from "../extensions/types.ts";
import {
	type BashOperations,
	type BashRenderState,
	type BashToolDetails,
	createBashToolDefinition,
	createLocalBashOperations,
} from "./bash.ts";
import { appendCommandOutputFooter, splitCommandOutputFooter } from "./command-outcome.ts";
import { createEditToolDefinition } from "./edit.ts";
import type { ToolDef } from "./index.ts";
import { inputSnapshot, type TestCommand, type TestCounts, testCommand, testCounts } from "./test-command.ts";
import { WorkspaceWrites } from "./workspace-writes.ts";
import { createWriteToolDefinition } from "./write.ts";

const TTL_MS = 120_000;
const MAX_RECORDS = 8;
const INLINE_LIMIT = 4096;

type BashResult = Awaited<ReturnType<ReturnType<typeof createBashToolDefinition>["execute"]>>;
type View = "summary" | "failures" | "full";

interface Observation {
	result: BashResult;
	at: number;
	body: string;
	input?: string;
	counts?: TestCounts;
	test?: TestCommand;
	casePath?: string;
	diagnostic?: string;
	notice?: string;
}

function diagnostics(text: string) {
	const lines = stripAnsi(text).split("\n");
	const selected = new Set<number>();
	for (let i = 0; i < lines.length && selected.size < 26; i++) {
		if (
			!/^\s*(?:not ok\b|FAIL\b|ERROR\b|✖|×|❯|AssertionError|Traceback|#?\s*(?:seed|input|expected|actual|counterexample)\b)/iu.test(
				lines[i],
			)
		)
			continue;
		for (let j = i; j < Math.min(lines.length, i + 5); j++) selected.add(j);
	}
	return Array.from(selected, (i) => lines[i])
		.join("\n")
		.slice(0, 2400);
}

// The standard shell preview contains the tail. Preserve early failures as
// well, without loading an unbounded trace or making another tool invocation.
async function failureExcerpt(item: Observation, path: string) {
	const last = diagnostics(item.body);
	if (item.result.details?.truncation?.truncated) {
		const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			if (!(await file.stat()).isFile()) throw new Error("일반 로그 파일만 확인할 수 있습니다.");
			const head = Buffer.alloc(128 * 1024);
			const { bytesRead } = await file.read(head, 0, head.length, 0);
			const first = diagnostics(head.toString("utf8", 0, bytesRead));
			if (first) return [...new Set([first, last])].filter(Boolean).join("\n").slice(0, 2400);
		} finally {
			await file.close();
		}
	}
	return last || stripAnsi(item.body).slice(-2400);
}

function passed(item: Observation) {
	const execution = item.result.details?.execution;
	return (
		!item.result.isError &&
		execution?.status === "exited" &&
		execution.exitCode === 0 &&
		!!item.counts &&
		item.counts.failed === 0 &&
		item.counts.passed > 0
	);
}

function present(item: Observation, reused: boolean, view: View): BashResult {
	const { counts, test, result, body } = item;
	const { execution, outputFooter, fullOutputPath } = result.details ?? {};
	const notes: string[] = [];
	if (reused) notes.push("이전 실행 결과 재사용 · 이번 호출에서는 실행하지 않음 · 새로 실행하려면 rerun=true");
	if (test) {
		const state = {
			exited: `종료 코드 ${execution?.exitCode}`,
			timed_out: "제한 시간 초과",
			signaled: "신호로 종료",
			canceled: "취소됨",
			unknown: "결과 미확인",
		}[execution?.status ?? "unknown"];
		notes.push([test.runner, state, test.seed && `시드 ${test.seed}`].filter(Boolean).join(" · "));
		if (counts) {
			notes.push(`검사 ${counts.total}건 · 통과 ${counts.passed} · 실패 ${counts.failed} · 제외 ${counts.skipped}`);
			if (execution?.status === "exited" && (execution.exitCode === 0) !== (counts.failed === 0))
				notes.push("종료 코드와 테스트 집계가 다릅니다. 원문을 확인하세요.");
		}
		if (item.casePath) notes.push(`회귀 사례 ${JSON.stringify(item.casePath)}`);
	}
	if (item.notice) notes.push(item.notice);
	let visible = body;
	if (fullOutputPath && view !== "full") {
		if (test && counts && passed(item)) visible = view === "failures" ? "실패 항목 없음" : "";
		else if (test && (view === "failures" || counts?.failed || item.casePath))
			visible = item.diagnostic || diagnostics(body) || body.slice(-INLINE_LIMIT);
		else if (body.length > INLINE_LIMIT) visible = `${body.slice(0, 900)}\n… 중간 생략 …\n${body.slice(-3000)}`;
	}
	const footer =
		fullOutputPath && (visible !== body || outputFooter?.notice)
			? { notice: `\n\n[전체 출력 ${JSON.stringify(fullOutputPath)}]`, status: outputFooter?.status ?? "" }
			: outputFooter;
	const text = appendCommandOutputFooter([...notes, visible].filter(Boolean).join("\n"), footer);
	const details = {
		...result.details,
		outputFooter: footer,
		...(test
			? {
					verification: {
						runner: test.runner,
						counts,
						seed: test.seed,
						reused,
						observedAt: item.at,
						casePath: item.casePath,
					},
				}
			: {}),
	};
	return { ...result, content: [{ type: "text", text }], details };
}

/** Holds short-lived observations for one request, never provider or approval state. */
export class WorkspaceExecution {
	private readonly cwd: string;
	private readonly agentDir: string;
	private readonly sessionId: () => string;
	private readonly writes?: WorkspaceWrites;
	readonly shell: BashOperations;
	private readonly recent = new Map<string, Observation>();
	private readonly running = new Map<string, Promise<void>>();
	private revision = 0;

	constructor(cwd: string, root: string | null, agentDir: string, sessionId: () => string) {
		this.cwd = cwd;
		this.agentDir = agentDir;
		this.sessionId = sessionId;
		if (root !== null) {
			this.writes = new WorkspaceWrites(cwd, root);
			this.shell = this.writes.shell(agentDir);
		} else {
			this.shell = createLocalBashOperations({ agentDir });
		}
	}

	get outputDirectory() {
		const id = createHash("sha256").update(this.sessionId()).digest("hex").slice(0, 32);
		return join(this.agentDir, "tool-output", id);
	}

	reset() {
		this.revision++;
		this.recent.clear();
	}

	preflight(name: string, args: unknown): string | undefined {
		if (!this.writes) {
			if (name === "edit" || name === "write") this.reset();
			return;
		}
		if (name === "powershell") return "쓰기 범위가 설정된 세션에서는 PowerShell을 실행할 수 없습니다.";
		if (name !== "edit" && name !== "write") return;
		if (!args || typeof args !== "object" || !("path" in args) || typeof args.path !== "string")
			return "잘못된 파일 경로입니다.";
		try {
			this.writes.beforeApproval(args.path);
		} catch {
			return `쓰기 범위를 확인할 수 없습니다. ${JSON.stringify(this.writes.root)} 안의 링크가 아닌 일반 파일을 사용하세요.`;
		}
		this.reset();
	}

	definitions(): ToolDef[] {
		if (!this.writes) {
			return [createWriteToolDefinition(this.cwd), createEditToolDefinition(this.cwd), this.bash()];
		}
		return [
			createWriteToolDefinition(this.cwd, { operations: this.writes.writer }),
			createEditToolDefinition(this.cwd, { operations: this.writes.edit }),
			this.bash(),
		];
	}

	private bash() {
		const base = createBashToolDefinition(this.cwd, {
			agentDir: this.agentDir,
			operations: this.shell,
			outputDirectory: () => this.outputDirectory,
			retainOutput: (command) => !!testCommand(command),
			persistOutputAboveChars: INLINE_LIMIT,
		});
		const parameters = Type.Object({
			...base.parameters.properties,
			rerun: Type.Optional(
				Type.Boolean({
					description: "같은 테스트를 반드시 새로 실행합니다. 반복 검증이나 실행 시간 측정에 사용합니다.",
				}),
			),
			testOutput: Type.Optional(
				Type.Union([Type.Literal("summary"), Type.Literal("failures"), Type.Literal("full")], {
					description:
						"테스트 요약, 실패 부분, 원래 출력 중 하나를 선택합니다. 같은 입력의 직전 기록이 있으면 재사용합니다.",
				}),
			),
		});
		const tool: ToolDefinition<typeof parameters, BashToolDetails | undefined, BashRenderState> = {
			...base,
			parameters,
			execute: async (id, args, signal, update, context) => {
				const test = testCommand(args.command);
				const key = JSON.stringify([args.command, args.timeout, this.sessionId()]);
				const run = async () => {
					if (!test) this.reset();
					const revision = this.revision;
					const input = test ? await inputSnapshot(this.cwd, signal) : undefined;
					const previous = this.recent.get(key);
					const view = args.testOutput ?? "summary";
					signal?.throwIfAborted();
					if (
						previous &&
						revision === this.revision &&
						!args.rerun &&
						input &&
						input === previous.input &&
						Date.now() - previous.at >= 0 &&
						Date.now() - previous.at < TTL_MS &&
						(passed(previous) || args.testOutput !== undefined) &&
						previous.result.details?.fullOutputPath &&
						existsSync(previous.result.details.fullOutputPath)
					) {
						return present(previous, true, view);
					}
					this.recent.delete(key);
					const result = await base.execute(id, args, signal, update, context);
					const block = result.content[0];
					if (block?.type !== "text" || !result.details?.execution) return result;
					const footer = result.details.outputFooter;
					const body = footer ? splitCommandOutputFooter(block.text, footer).body : block.text;
					const observation: Observation = {
						body,
						result,
						input,
						test,
						at: Date.now(),
						counts: test ? testCounts(test.runner, body) : undefined,
					};
					if (test) {
						await this.retain(observation, test, args.timeout, signal);
						if (
							input &&
							!observation.notice &&
							result.details.execution.status === "exited" &&
							!signal?.aborted &&
							input === (await inputSnapshot(this.cwd, signal)) &&
							revision === this.revision
						) {
							if (this.recent.size >= MAX_RECORDS) {
								const oldest = this.recent.keys().next().value;
								if (oldest !== undefined) this.recent.delete(oldest);
							}
							this.recent.set(key, observation);
						}
					}
					return present(observation, false, view);
				};
				return test ? this.serializeTest(key, run) : run();
			},
		};
		return tool;
	}

	// Only identical tests wait for one another. The agent loop still schedules
	// independent reads and other tools. Each waiter rechecks its own inputs.
	private async serializeTest(key: string, run: () => Promise<BashResult>) {
		const prior = this.running.get(key);
		let release!: () => void;
		const current = new Promise<void>((resolve) => {
			release = resolve;
		});
		this.running.set(key, current);
		try {
			await prior;
			return await run();
		} finally {
			release();
			if (this.running.get(key) === current) this.running.delete(key);
		}
	}

	private async retain(item: Observation, test: TestCommand, timeout?: number, signal?: AbortSignal) {
		const details = item.result.details;
		if (!details?.execution) return;
		try {
			if (!details.fullOutputPath) {
				item.notice = "전체 로그를 저장하지 못해 이 결과를 재사용하지 않습니다.";
				return;
			}
			if (details.execution.status !== "exited" || (!details.execution.exitCode && !item.counts?.failed)) return;
			item.diagnostic = await failureExcerpt(item, details.fullOutputPath);
			signal?.throwIfAborted();
			const dir = join(dirname(details.fullOutputPath), "regressions");
			await mkdir(dir, { recursive: true, mode: 0o700 });
			if (!(await lstat(dir)).isDirectory()) throw new Error("회귀 기록 폴더가 잘못되었습니다.");
			const casePath = join(dir, `${randomUUID()}.json`);
			// Preserve the exact, restricted invocation and observed failure. Loading a
			// session never runs the recorded command or grants future permission.
			await writeFile(
				casePath,
				`${JSON.stringify(
					{
						version: 1,
						...test,
						timeout,
						observedAt: item.at,
						snapshot: item.input,
						counts: item.counts,
						execution: details.execution,
						output: details.fullOutputPath,
						// Keep limited failure evidence when the larger private log expires.
						diagnostic: item.diagnostic,
					},
					null,
					2,
				)}\n`,
				{ flag: "wx", mode: 0o600 },
			);
			item.casePath = casePath;
		} catch {
			signal?.throwIfAborted();
			item.notice = "검증 기록을 온전히 저장하지 못했습니다. 실행 결과를 확인한 뒤 재실행 여부를 결정하세요.";
		}
	}
}
