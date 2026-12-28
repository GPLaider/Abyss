import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@abyss/coding-agent";
import { contentText } from "@abyss/providers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isWriteScopeDisabled, workspaceWriteRoot } from "../src/abyss-approval.ts";
import { shellWriteScopeAvailable } from "./support/shell-write-scope.ts";
import { catalog } from "../src/abyss-catalog.ts";
import { createAbyssTurn, withNewSession, withSavedSession } from "../src/abyss-runtime.ts";
import { finalVerification, testObservation, verifyReport } from "../src/abyss-verification.ts";

let home: string;
let cwd: string;
const supported = shellWriteScopeAvailable();
let nextId = 0;
function response(content: string, args?: Record<string, unknown>) {
	const tool = {
		index: 0,
		id: `call-${nextId++}`,
		type: "function",
		function: { name: content, arguments: JSON.stringify(args) },
	};
	const delta = { role: "assistant", ...(args ? { tool_calls: [tool] } : { content }) };
	const data = {
		id: "r",
		model: "local",
		choices: [{ index: 0, delta, finish_reason: args ? "tool_calls" : "stop" }],
		usage: { prompt_tokens: 200, completion_tokens: 20 },
	};
	return new Response(`data: ${JSON.stringify(data)}\n\ndata: [DONE]\n\n`, {
		headers: { "Content-Type": "text/event-stream" },
	});
}
beforeEach(() => {
	home = realpathSync(mkdtempSync(join(tmpdir(), "abyss-workspace-")));
	cwd = join(home, "workspace");
	mkdirSync(join(cwd, "work", "src"), { recursive: true });
	mkdirSync(join(cwd, "other"));
	for (const key of ["HOME", "USERPROFILE", "ABYSS_HOME"]) vi.stubEnv(key, home);
	vi.stubEnv("ABYSS_OPENGATEWAY", "0");
	vi.stubEnv("ABYSS_WRITE_ROOT", undefined);
	vi.stubEnv("ABYSS_NO_WRITE_SCOPE", undefined);
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => response("끝")),
	);
	writeFileSync(
		join(home, "providers.json"),
		JSON.stringify({
			profiles: [
				{
					id: "mock",
					enabled: true,
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:9999",
					models: [{ id: "local", contextWindow: 32000, maxTokens: 1024 }],
				},
			],
		}),
	);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	rmSync(home, { recursive: true, force: true });
});

it("intersects host, environment and saved roots across resume, refusing malformed or unrelated roots", async () => {
	const folder = join(cwd, "work", "src");
	vi.stubEnv("ABYSS_WRITE_ROOT", "work");
	const id = await withNewSession(cwd, async (manager) => {
		expect(workspaceWriteRoot(manager, ".")).toBe(join(cwd, "work"));
		expect(workspaceWriteRoot(manager, ".", "work/src")).toBe(folder);
		expect(() => workspaceWriteRoot(manager, "other")).toThrow();
		manager.appendModelChange("mock", "local");
		return manager.getSessionId();
	});
	vi.stubEnv("ABYSS_WRITE_ROOT", undefined);
	await withSavedSession(cwd, id, async (manager) => {
		expect(workspaceWriteRoot(manager)).toBe(folder);
		expect(workspaceWriteRoot(manager, "work")).toBe(folder);
		for (const path of ["..", "", "missing", "other"]) expect(() => workspaceWriteRoot(manager, path)).toThrow();
	});
	const malformed = SessionManager.inMemory(cwd);
	malformed.appendCustomEntry("abyss.writeRoot", 42);
	expect(() => workspaceWriteRoot(malformed)).toThrow();
});

it.skipIf(process.platform === "win32")(
	"rejects linked roots and rejects out-of-scope model writes before requesting approval",
	async () => {
		symlinkSync(join(cwd, "other"), join(cwd, "work", "alias"));
		const manager = SessionManager.inMemory(cwd);
		expect(() => workspaceWriteRoot(manager, "work/alias")).toThrow();
		vi.stubEnv("ABYSS_WRITE_ROOT", "work");
		const approve = vi.fn(async () => true);
		const { session } = await createAbyssTurn(
			manager,
			"",
			catalog(),
			"mock/local",
			undefined,
			"interactive",
			approve,
		);
		try {
			for (const path of ["../outside", "other/blocked", "work/alias/blocked", "work/safe"]) {
				vi.mocked(fetch).mockResolvedValueOnce(response("write", { path, content: "test" }));
				await session.prompt("write");
			}
			expect(approve).toHaveBeenCalledOnce();
			expect(existsSync(join(home, "outside"))).toBe(false);
			expect(existsSync(join(cwd, "other", "blocked"))).toBe(false);
			expect(readFileSync(join(cwd, "work", "safe"), "utf8")).toBe("test");
		} finally {
			session.dispose();
		}
	},
);

it.runIf(supported)(
	"runs scoped shell calls through the actual agent, keeps approvals, offers views and diagnoses inflated counts",
	async () => {
		writeFileSync(join(cwd, "check.test.mjs"), "import {test} from 'node:test'; test('확인',()=>{});");
		const approve = vi.fn(async () => true);
		const { session } = await createAbyssTurn(
			SessionManager.inMemory(cwd),
			"",
			catalog(),
			"mock/local",
			undefined,
			"interactive",
			approve,
		);
		try {
			const command = "SEED=42 node --test --test-reporter=tap check.test.mjs";
			vi.mocked(fetch)
				.mockResolvedValueOnce(response("bash", { command }))
				.mockResolvedValueOnce(response("bash", { command, testOutput: "full" }))
				.mockResolvedValueOnce(response("테스트 2건 통과"));
			await session.prompt("검사");
			const results = session.messages.filter((m) => m.role === "toolResult");
			expect(approve).toHaveBeenCalledTimes(2);
			expect(results).toHaveLength(2);
			expect(results[0].details).toMatchObject({
				verification: { seed: "42", reused: false, counts: { passed: 1 } },
			});
			expect(results[1].details).toMatchObject({ verification: { seed: "42", reused: true } });
			expect(contentText(results[1].content)).toContain("TAP version");
			expect(finalVerification(session.messages)).toContain("1건 중 1건");
			expect(verifyReport(session.messages, "테스트 1/1 통과")).toBeUndefined();
			expect(verifyReport(session.messages, "테스트 1/3 통과")).toContain("단일 실행");
			expect(verifyReport(session.messages, "3개 테스트 통과")).toContain("단일 실행");
			expect(JSON.stringify(testObservation(results[0].details))).not.toContain(home);
			expect(
				testObservation({
					execution: { status: "exited", exitCode: 0 },
					verification: {
						runner: "node",
						observedAt: 1,
						reused: false,
						counts: { total: 3, passed: 4, failed: 0, skipped: 0 },
					},
				}),
			).toBeUndefined();
			vi.mocked(fetch).mockResolvedValueOnce(response("bash", { command }));
			await session.prompt("다음 요청");
			expect(session.messages.at(-2)).toMatchObject({ details: { verification: { reused: false } } });
		} finally {
			session.dispose();
		}
	},
);

it.runIf(supported)(
	"gates interactive shell commands and keeps failed exits distinct from the model's success claim",
	async () => {
		vi.stubEnv("ABYSS_WRITE_ROOT", "work");
		const { session } = await createAbyssTurn(
			SessionManager.inMemory(cwd),
			"",
			catalog(),
			"mock/local",
			undefined,
			"interactive",
			async () => true,
		);
		try {
			expect((await session.executeBash("echo hi > other/blocked")).exitCode).not.toBe(0);
			expect(existsSync(join(cwd, "other", "blocked"))).toBe(false);
			expect((await session.executeBash("echo ok > work/good")).exitCode).toBe(0);
			vi.mocked(fetch)
				.mockResolvedValueOnce(response("bash", { command: "node --test missing.test.mjs" }))
				.mockResolvedValueOnce(response("모든 테스트 통과"));
			await session.prompt("검증");
			expect(finalVerification(session.messages)).toContain("종료 코드 1");
			expect(verifyReport(session.messages, "테스트 1건도 통과하지 못했습니다.")).toBeUndefined();
			expect(verifyReport(session.messages, "모든 테스트가 통과한 게 아닙니다.")).toBeUndefined();
			expect(verifyReport(session.messages, "테스트 1개 통과하지 못했습니다.")).toBeUndefined();
		} finally {
			session.dispose();
		}
	},
);

it("compares explicit units and ratios with the current turn and appends feedback without rewriting a report", async () => {
	writeFileSync(join(cwd, "units.txt"), "시간 정의 1단위 = 5분\n");
	const text = "5.3단위 = 5.3분, 30/39 (90%)";
	const { session } = await createAbyssTurn(
		SessionManager.inMemory(cwd),
		"",
		catalog(),
		"mock/local",
		undefined,
		"interactive",
		async () => true,
	);
	try {
		vi.mocked(fetch)
			.mockResolvedValueOnce(response("read", { path: "units.txt" }))
			.mockResolvedValueOnce(response("write", { path: "report.md", content: text }))
			.mockResolvedValueOnce(response(text));
		await session.prompt("정리");
		expect(readFileSync(join(cwd, "report.md"), "utf8")).toBe(text);
		const result = session.messages.at(-2);
		if (result?.role !== "toolResult") throw new Error("missing report result");
		expect(contentText(result.content)).toContain("26.5분");
		expect(finalVerification(session.messages)).toContain("76.9231%");
		expect(verifyReport(session.messages, "5.3단위 = 26.5분, 30/39 (77%), 2000ms = 2s")).toBeUndefined();
		expect(verifyReport(session.messages, "2000ms = 3s")).toContain("2s");
		expect(verifyReport(session.messages, "테스트 4개 통과")).toContain("실행 기록이 없습니다");
		expect(verifyReport(session.messages, "실행 시간 30분, 이전 6건, 시드 7")).toBeUndefined();
		expect(fetch).toHaveBeenCalledTimes(3);
		vi.mocked(fetch)
			.mockResolvedValueOnce(response("ls", { path: "." }))
			.mockResolvedValueOnce(response(text.split(",")[0]));
		await session.prompt("별도 질문");
		expect(finalVerification(session.messages)).toBeUndefined();
	} finally {
		session.dispose();
	}
});

it("parses ABYSS_NO_WRITE_SCOPE and --no-write-scope opt-in values", () => {
	expect(isWriteScopeDisabled(false, {})).toBe(false);
	for (const val of ["", "0", "false", "no", "off"]) {
		expect(isWriteScopeDisabled(false, { ABYSS_NO_WRITE_SCOPE: val })).toBe(false);
	}
	for (const val of ["1", "true", "TRUE", "yes", "YES", " 1 "]) {
		expect(isWriteScopeDisabled(false, { ABYSS_NO_WRITE_SCOPE: val })).toBe(true);
	}
	expect(isWriteScopeDisabled(true, {})).toBe(true);
	expect(isWriteScopeDisabled(true, { ABYSS_NO_WRITE_SCOPE: "0" })).toBe(true);
});

it("allows out-of-workspace edit, write, and unconfined bash only when opted into no-write-scope", async () => {
	const outsideDefault = join(home, "blocked-default.txt");
	const defaultApprove = vi.fn(async () => true);
	const confined = await createAbyssTurn(
		SessionManager.inMemory(cwd),
		"",
		catalog(),
		"mock/local",
		undefined,
		"interactive",
		defaultApprove,
	);
	try {
		vi.mocked(fetch).mockResolvedValueOnce(response("write", { path: outsideDefault, content: "nope" }));
		await confined.session.prompt("write outside");
		expect(defaultApprove).not.toHaveBeenCalled();
		expect(existsSync(outsideDefault)).toBe(false);
	} finally {
		confined.session.dispose();
	}

	for (const mode of ["flag", "env"] as const) {
		vi.stubEnv("ABYSS_NO_WRITE_SCOPE", mode === "env" ? "1" : undefined);
		const outsideDir = join(home, `unconfined-${mode}`);
		const outsideFile = join(outsideDir, "config.txt");
		const bashFile = join(outsideDir, "bash.txt");
		const execFile = join(outsideDir, "exec.txt");
		const approve = vi.fn(async () => true);
		const { session } = await createAbyssTurn(
			SessionManager.inMemory(cwd),
			"",
			catalog(),
			"mock/local",
			undefined,
			"interactive",
			approve,
			undefined,
			undefined,
			undefined,
			mode === "flag",
		);
		try {
			vi.mocked(fetch)
				.mockResolvedValueOnce(response("write", { path: outsideFile, content: "alpha" }))
				.mockResolvedValueOnce(response("edit", { path: outsideFile, edits: [{ oldText: "alpha", newText: "beta" }] }))
				.mockResolvedValueOnce(
					response("bash", {
						command: `printf ok > ${JSON.stringify(bashFile)} && printf '%s' "\${TMPDIR:-}"`,
					}),
				);
			await session.prompt("unconfined ops");
			expect(approve).toHaveBeenCalledTimes(3);
			expect(readFileSync(outsideFile, "utf8")).toBe("beta");
			expect(readFileSync(bashFile, "utf8")).toBe("ok");
			const bashResult = session.messages.filter((m) => m.role === "toolResult").at(-1);
			expect(bashResult && contentText(bashResult.content)).not.toContain(".abyss-tmp-");
			const execResult = await session.executeBash(`printf exec-ok > ${JSON.stringify(execFile)}`);
			expect(execResult.exitCode).toBe(0);
			expect(readFileSync(execFile, "utf8")).toBe("exec-ok");
		} finally {
			session.dispose();
		}
	}
});
