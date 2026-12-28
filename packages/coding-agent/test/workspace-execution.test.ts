import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inputSnapshot, testCommand, testCounts } from "../src/core/tools/test-command.ts";
import { wrapToolDefinition } from "../src/core/tools/tool-definition-wrapper.ts";
import { WorkspaceExecution } from "../src/core/tools/workspace-execution.ts";
import { shellWriteScopeAvailable, workspaceTempPrefix } from "../src/core/tools/workspace-writes.ts";

const supported = shellWriteScopeAvailable();
let home: string;
let cwd: string;
let execution: WorkspaceExecution;
beforeEach(() => {
	home = realpathSync(mkdtempSync(join(tmpdir(), "test-results-")));
	cwd = join(home, "work");
	mkdirSync(cwd);
	execution = new WorkspaceExecution(cwd, ".", home, () => "session");
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});

const command = "SEED=5 node --test --test-reporter=tap check.test.mjs";
const success = "import {test} from 'node:test'; test('증거',()=>{});";
const failure = "import {test} from 'node:test'; test('seed '+process.env.SEED,()=>{throw Error('failed assertion')});";

function fixture(source = success) {
	writeFileSync(join(cwd, "check.test.mjs"), source);
	const definition = execution.definitions().find((def) => def.name === "bash");
	if (!definition) throw new Error("missing bash");
	const bash = wrapToolDefinition(definition);
	const calls = vi.spyOn(execution.shell, "exec");
	const run = (options: Record<string, unknown> = {}, signal?: AbortSignal) =>
		bash.execute("test", { command, ...options }, signal);
	return { calls, run };
}

it("recognizes direct test runners only, without reducing scripts, pipes or substitutions to cache keys", () => {
	for (const cmd of [
		"node --test",
		command,
		"cd work && node test/oracle.test.mjs 5 300",
		"python3 -m unittest -v",
		"pytest -q",
		"pnpm exec vitest --run test/example.test.ts",
	]) {
		expect(testCommand(cmd)?.command).toBe(cmd);
	}
	for (const cmd of [
		"node task.js",
		"cd /tmp && node --test",
		"SEED=x node --test",
		"SEED=2 TEST_SEED=3 node --test",
		"node --test | tail",
		"node --test > out",
		"node --test; echo done",
		"node --test ../outside",
		"node --test $(echo x)",
		"node --test\n",
		"node --test && node --test",
		"npm test",
		"pnpm exec vitest --watch",
		"node --test --update-snapshots",
	]) {
		expect(testCommand(cmd)).toBeUndefined();
	}
});

it("does not promote malformed, repeated or incomplete counts", () => {
	expect(testCommand("node oracle.test.mjs --seed 23")?.seed).toBe("23");
	expect(testCommand("node oracle.test.mjs --seed missing")).toBeUndefined();
	expect(testCounts("vitest", "Tests 2 passed (2)\nTests 4 passed (4)")).toBeUndefined();
	expect(testCounts("pytest", "2 passed, 2 passed in 1.3s")).toBeUndefined();
	expect(testCounts("pytest", "2 passed in 1.1s\n1 failed in 1.2s")).toBeUndefined();
	expect(testCounts("unittest", "Ran 2 tests in 0.03s\nOK\nRan 4 tests in 0.03s\nOK")).toBeUndefined();
	expect(testCounts("node", "# tests 4\n# pass 3\n# fail 0\n# skipped 1")).toEqual({
		total: 4,
		passed: 3,
		failed: 0,
		skipped: 1,
	});
	expect(testCounts("node", "ℹ tests 2\nℹ pass 1\nℹ fail 1")).toMatchObject({ failed: 1 });
	expect(testCounts("node", "# tests 4\n# pass 4\n# fail 1")).toBeUndefined();
	expect(testCounts("node", "# tests 4\n# pass 4\n# fail 0\n# tests 4")).toBeUndefined();
	expect(testCounts("node", "# pass 1")).toBeUndefined();
	expect(testCounts("vitest", "  Tests  2 failed | 5 passed (7)")).toMatchObject({ passed: 5, failed: 2 });
	expect(testCounts("pytest", "== 3 failed, 8 passed in 1.4s ==")).toMatchObject({ total: 11, failed: 3 });
	expect(testCounts("unittest", "Ran 3 tests in 0.001s\n\nOK (skipped=1)\n")).toMatchObject({
		total: 3,
		passed: 2,
		skipped: 1,
	});
});

it.runIf(supported)(
	"reuses one observed result across views, rechecks source, seed, timeout and explicit reruns",
	async () => {
		const { run, calls } = fixture();
		const first = await run();
		expect(first.details).toMatchObject({
			execution: { status: "exited", exitCode: 0 },
			verification: { counts: { passed: 1, failed: 0 }, seed: "5", reused: false },
		});
		expect(first.content).toEqual([{ type: "text", text: expect.stringContaining("검사 1건") }]);
		const path = first.details.fullOutputPath;
		expect(path.startsWith(`${execution.outputDirectory}/`)).toBe(true);
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(readFileSync(path, "utf8")).toContain("TAP version");
		const detail = await run({ testOutput: "full" });
		expect(detail.content[0]).toMatchObject({ text: expect.stringContaining("ok 1") });
		expect(detail.details).toMatchObject({ fullOutputPath: path, verification: { reused: true } });
		await run();
		expect(calls).toHaveBeenCalledTimes(1);
		await run({ rerun: true });
		await run({ command: command.replace("=5", "=6") });
		await run({ timeout: 20 });
		expect(calls).toHaveBeenCalledTimes(4);
		writeFileSync(join(cwd, "fixture"), "a");
		await run();
		writeFileSync(join(cwd, "fixture"), "b");
		await run();
		writeFileSync(join(cwd, "check.test.mjs"), `${success}\n`);
		await run();
		expect(calls).toHaveBeenCalledTimes(7);
		execution.reset();
		await run();
		expect(calls).toHaveBeenCalledTimes(8);
	},
);

it.runIf(supported)(
	"keeps a failure receipt through a later fix without treating it as a successful check",
	async () => {
		const { run, calls } = fixture(failure);
		const result = await run();
		expect(result.details).toMatchObject({
			execution: { exitCode: 1 },
			verification: { counts: { failed: 1 }, reused: false },
		});
		const { casePath } = result.details.verification;
		expect(statSync(casePath).mode & 0o777).toBe(0o600);
		const receipt = JSON.parse(readFileSync(casePath, "utf8"));
		expect(receipt).toMatchObject({ command, seed: "5", execution: { exitCode: 1 } });
		expect(readFileSync(receipt.output, "utf8")).toContain("failed assertion");
		expect(receipt.diagnostic).toContain("not ok 1 - seed 5");
		const prior = await run({ testOutput: "failures" });
		expect(prior.content[0]).toMatchObject({ text: expect.stringContaining("not ok") });
		expect(prior.details).toMatchObject({ execution: { exitCode: 1 }, verification: { reused: true } });
		expect(calls).toHaveBeenCalledTimes(1);
		await run();
		expect(calls).toHaveBeenCalledTimes(2);
		writeFileSync(join(cwd, "check.test.mjs"), success);
		const fixed = await run();
		expect(fixed.details).toMatchObject({
			execution: { exitCode: 0 },
			verification: { counts: { passed: 1 }, reused: false },
		});
		expect(calls).toHaveBeenCalledTimes(3);
		expect(JSON.parse(readFileSync(casePath, "utf8"))).toEqual(receipt);
	},
);

it.runIf(supported)("waits only for matching tests, and invalidates after a runner environment change", async () => {
	const { run, calls } = fixture();
	const [summary, detail] = await Promise.all([run(), run({ testOutput: "full" })]);
	expect(calls).toHaveBeenCalledTimes(1);
	expect(summary.details.verification.reused).toBe(false);
	expect(detail.details.verification.reused).toBe(true);
	vi.stubEnv("TRIALS", "2123");
	await run();
	expect(calls).toHaveBeenCalledTimes(2);
	await Promise.all([run({ rerun: true }), run({ rerun: true })]);
	expect(calls).toHaveBeenCalledTimes(4);
});

it.runIf(supported)("does not replay a timed out check as a completed invocation", async () => {
	const { run, calls } = fixture(
		"import {test} from 'node:test';test('slow',()=>new Promise(r=>setTimeout(r,5000)));",
	);
	for (let i = 0; i < 2; i++) {
		const result = await run({ timeout: 0.15, testOutput: "full" });
		expect(result.details).toMatchObject({ execution: { status: "timed_out" }, verification: { reused: false } });
	}
	expect(calls).toHaveBeenCalledTimes(2);
});

it("does not reuse a summary when storage fails and keeps the original text visible", async () => {
	const { run, calls } = fixture();
	writeFileSync(join(home, "tool-output"), "occupied");
	calls.mockImplementation(async (_command, _cwd, options) => {
		options.onData(Buffer.from("TAP version 13\n# tests 1\n# pass 1\n# fail 0\n"));
		return { exitCode: 0 };
	});
	for (let i = 0; i < 2; i++) {
		const result = await run();
		expect(result.details.fullOutputPath).toBeUndefined();
		if (result.content[0].type !== "text") throw new Error("Expected a textual fallback");
		expect(result.content[0].text).toContain("저장하지 못해");
		expect(result.content[0].text).toContain("TAP version 13");
	}
	expect(calls).toHaveBeenCalledTimes(2);
});

it("binds retained files to the current session and keeps empty logs empty", async () => {
	let id = "first";
	execution = new WorkspaceExecution(cwd, ".", home, () => id);
	const { run, calls } = fixture();
	calls.mockResolvedValueOnce({ exitCode: 0 });
	const result = await run();
	const first = execution.outputDirectory;
	expect(result.details.fullOutputPath.startsWith(`${first}/`)).toBe(true);
	expect(readFileSync(result.details.fullOutputPath, "utf8")).toBe("");
	id = "second";
	calls.mockImplementationOnce(async (_command, _cwd, options) => {
		options.onData(Buffer.from("x".repeat(10000)));
		return { exitCode: 1 };
	});
	const other = await run();
	expect(execution.outputDirectory).not.toBe(first);
	expect(other.details.fullOutputPath.startsWith(`${execution.outputDirectory}/`)).toBe(true);
	expect(other.details.verification.casePath.startsWith(`${execution.outputDirectory}/regressions/`)).toBe(true);
	expect(readFileSync(other.details.fullOutputPath, "utf8")).toHaveLength(10000);
});

it("preserves an early counterexample when the failure is outside the inline tail", async () => {
	const { run, calls } = fixture();
	calls.mockImplementationOnce(async (_command, _cwd, options) => {
		options.onData(
			Buffer.from(
				`not ok 1 - oracle\ninput: [1,0]\nexpected: 0\nactual: 1\n${"trace\n".repeat(20000)}# tests 1\n# pass 0\n# fail 1\n`,
			),
		);
		return { exitCode: 1 };
	});
	const result = await run();
	const receipt = JSON.parse(readFileSync(result.details.verification.casePath, "utf8"));
	expect(receipt.diagnostic).toContain("input: [1,0]");
	expect(receipt.diagnostic).toContain("expected: 0");
	expect(receipt.diagnostic).toContain("actual: 1");
	expect(receipt.diagnostic.length).toBeLessThanOrEqual(2400);
	const failures = await run({ testOutput: "failures" });
	expect(failures.content[0]).toMatchObject({ text: expect.stringContaining("input: [1,0]") });
	expect(calls).toHaveBeenCalledTimes(1);
});

it.runIf(supported)("does not reuse modified, expired, canceled or side-effecting checks", async () => {
	const { run, calls } = fixture();
	const a = await run();
	rmSync(a.details.fullOutputPath);
	await run();
	const later = Date.now() + 150000;
	vi.spyOn(Date, "now").mockReturnValue(later);
	await run();
	expect(calls).toHaveBeenCalledTimes(3);
	await expect(run({}, AbortSignal.abort())).rejects.toThrow();
	expect(calls).toHaveBeenCalledTimes(3);
	const side = `${success}\nimport {appendFileSync} from 'node:fs'; appendFileSync('runs','!');`;
	writeFileSync(join(cwd, "check.test.mjs"), side);
	await run();
	await run();
	expect(readFileSync(join(cwd, "runs"), "utf8")).toBe("!!");
	const raw = { command: "printf . >> raw" };
	await run(raw);
	await run(raw);
	expect(readFileSync(join(cwd, "raw"), "utf8")).toBe("..");
});

it.runIf(supported)("retains large shell logs and execution state while returning a compact preview", async () => {
	const { run } = fixture();
	for (const length of [9000, 90000]) {
		const a = await run({ command: `node -e 'console.log("한".repeat(${length}))'; exit 7` });
		expect(a.details).toMatchObject({ execution: { status: "exited", exitCode: 7 } });
		expect(readFileSync(a.details.fullOutputPath, "utf8")).toBe(`${"한".repeat(length)}\n`);
		expect(a.content[0]).toMatchObject({ text: expect.stringContaining(a.details.fullOutputPath) });
		expect(JSON.stringify(a.content).length).toBeLessThan(5100);
	}
});

it.skipIf(process.platform === "win32")("does not follow links when identifying inputs", async () => {
	symlinkSync(home, join(cwd, "loop"));
	expect(await inputSnapshot(cwd)).toBeUndefined();
});

it("ignores the scoped Bash tool's own temporary directories", async () => {
	const before = await inputSnapshot(cwd);
	mkdirSync(join(cwd, `${workspaceTempPrefix}live`));
	writeFileSync(join(cwd, `${workspaceTempPrefix}live`, "scratch"), "x");
	expect(await inputSnapshot(cwd)).toBe(before);
	writeFileSync(join(cwd, "input.txt"), "one");
	expect(await inputSnapshot(cwd)).not.toBe(before);
});

it("runs unconfined file and shell operations when writeRoot is null without requiring a sandbox launcher", async () => {
	const unconfined = new WorkspaceExecution(cwd, null, home, () => "unconfined");
	const outsideDir = join(home, "outside-config");
	const outsideFile = join(outsideDir, "settings.txt");
	expect(unconfined.preflight("write", { path: outsideFile })).toBeUndefined();
	expect(unconfined.preflight("edit", { path: outsideFile })).toBeUndefined();
	const defs = new Map(unconfined.definitions().map((def) => [def.name, wrapToolDefinition(def)]));
	const write = defs.get("write");
	const edit = defs.get("edit");
	const bash = defs.get("bash");
	if (!write || !edit || !bash) throw new Error("missing tools");
	await write.execute("w1", { path: outsideFile, content: "before value" });
	expect(readFileSync(outsideFile, "utf8")).toBe("before value");
	await edit.execute("e1", { path: outsideFile, edits: [{ oldText: "before", newText: "after" }] });
	expect(readFileSync(outsideFile, "utf8")).toBe("after value");
	const bashOut = join(outsideDir, "from-bash.txt");
	const res = await bash.execute("b1", {
		command: `printf shell-ok > ${JSON.stringify(bashOut)} && printf '%s' "\${TMPDIR:-}"`,
	});
	expect(res.details).toMatchObject({ execution: { status: "exited", exitCode: 0 } });
	expect(readFileSync(bashOut, "utf8")).toBe("shell-ok");
	const text = res.content[0]?.type === "text" ? res.content[0].text : "";
	expect(text).not.toContain(workspaceTempPrefix);
});
