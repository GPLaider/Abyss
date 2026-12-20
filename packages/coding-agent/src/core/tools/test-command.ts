import { createHash } from "node:crypto";
import { lstat, opendir } from "node:fs/promises";
import { join } from "node:path";
import { stripAnsi } from "../../utils/ansi.ts";
import { workspaceTempPrefix } from "./workspace-writes.ts";

export interface TestCommand {
	runner: "node" | "vitest" | "pytest" | "unittest";
	seed?: string;
	command: string;
}

export interface TestCounts {
	total: number;
	passed: number;
	failed: number;
	skipped: number;
}

// This deliberately recognizes a small grammar. Never split a pipeline, a script,
// an arbitrary environment assignment or a redirect into a supposedly pure test.
export function testCommand(command: string): TestCommand | undefined {
	if (command.length > 2048 || /[\r\n]/u.test(command)) return;
	const invocation = command.trim().replace(/^cd +[\w.][\w./-]* +&& +/u, "");
	if (!/^[\w./= -]+$/u.test(invocation) || /(?:^|[ /])\.\.(?:\/| |$)/u.test(command)) return;
	const args = invocation.split(/ +/u);
	let seed: string | undefined;
	while (args.length && /^(?:SEED|TEST_SEED|FUZZ_SEED|RUNS|ITERATIONS|TRIALS)=\d{1,15}$/u.test(args[0])) {
		const assignment = args.shift();
		if (assignment?.includes("SEED=")) {
			if (seed !== undefined) return;
			seed = assignment.split("=")[1];
		}
	}
	const exe = args.shift();
	let runner: TestCommand["runner"];
	if (
		exe === "node" &&
		(args[0] === "--test" || /(?:^|\/)(?:[\w.-]+\.test|test[_-][\w.-]+)\.[cm]?js$/u.test(args[0] ?? ""))
	) {
		runner = "node";
	} else if (
		(exe === "python3" || exe === "python") &&
		args[0] === "-m" &&
		(args[1] === "unittest" || args[1] === "pytest")
	) {
		runner = args[1];
		args.splice(0, 2);
	} else if (exe === "pytest") {
		runner = "pytest";
	} else if (exe === "vitest" || (exe === "pnpm" && args.shift() === "exec" && args.shift() === "vitest")) {
		if (args[0] !== "run" && args[0] !== "--run") return;
		runner = "vitest";
	} else return;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--seed" || arg === "--test-seed") {
			if (seed !== undefined || !/^\d{1,15}$/u.test(args[i + 1] ?? "")) return;
			seed = args[++i];
			continue;
		}
		if (
			/^(?:--test|--run|--test-reporter=(?:tap|spec)|--test-concurrency=\d+|--test-only|--no-color|--no-coverage|-q|-v|-s|-x|-vv)$/u.test(
				arg,
			)
		)
			continue;
		if (/^--(?:seed|test-seed)=\d{1,15}$/u.test(arg)) {
			if (seed !== undefined) return;
			seed = arg.split("=")[1];
			continue;
		}
		if (!/^[\w.][\w./-]*$/u.test(arg)) return;
	}
	return { runner, seed, command };
}

function counts(total: number, passed: number, failed: number, skipped: number): TestCounts | undefined {
	if (![total, passed, failed, skipped].every((n) => Number.isSafeInteger(n) && n >= 0)) return;
	if (total !== passed + failed + skipped) return;
	return { total, passed, failed, skipped };
}

export function testCounts(runner: TestCommand["runner"], raw: string): TestCounts | undefined {
	const text = stripAnsi(raw).replace(/\r/gu, "");
	if (runner === "node") {
		const values = new Map<string, number>();
		for (const [, key, raw] of text.matchAll(/^(?:#|ℹ)\s+(tests|pass|fail|cancelled|skipped|todo) +(\d+) *$/gmu)) {
			if (values.has(key)) return;
			values.set(key, Number(raw));
		}
		if (values.get("cancelled")) return;
		return counts(
			values.get("tests") ?? -1,
			values.get("pass") ?? -1,
			values.get("fail") ?? -1,
			(values.get("skipped") ?? 0) + (values.get("todo") ?? 0),
		);
	}
	if (runner === "unittest") {
		if (text.match(/^Ran \d+ tests? in /gmu)?.length !== 1) return;
		const match = /(?:^|\n)Ran (\d+) tests? in [\d.]+s\s+(OK|FAILED)(?: \(([^)\n]*)\))?\s*$/u.exec(text);
		if (!match) return;
		const total = Number(match[1]);
		const tail = match[3] ?? "";
		if (tail && !/^(?:failures|errors|skipped)=\d+(?:, (?:failures|errors|skipped)=\d+)*$/u.test(tail)) return;
		const failed = Number(/failures=(\d+)/u.exec(tail)?.[1] ?? 0) + Number(/errors=(\d+)/u.exec(tail)?.[1] ?? 0);
		const skipped = Number(/skipped=(\d+)/u.exec(tail)?.[1] ?? 0);
		if ((match[2] === "OK") !== (failed === 0)) return;
		return counts(total, total - failed - skipped, failed, skipped);
	}
	const summary =
		runner === "vitest"
			? /^[ \t]*Tests +(.{1,200}) \((\d+)\) *$/gmu
			: /^=* *((?:\d+ (?:passed|failed|skipped|errors?)(?:, )?)+) in [\d.]+s *=* *$/gmu;
	const [line, duplicate] = text.matchAll(summary);
	if (!line || duplicate) return;
	const values = new Map<string, number>();
	for (const part of line[1].split(runner === "vitest" ? /\s*\|\s*/u : /, /u)) {
		const field = /^(\d+) (passed|failed|skipped|todo|errors?)$/u.exec(part);
		if (!field) return;
		const name = field[2] === "error" ? "errors" : field[2];
		if (values.has(name)) return;
		values.set(name, Number(field[1]));
	}
	const passed = values.get("passed") ?? 0;
	const failed = (values.get("failed") ?? 0) + (values.get("errors") ?? 0);
	const skipped = (values.get("skipped") ?? 0) + (values.get("todo") ?? 0);
	return counts(Number(line[2] ?? passed + failed + skipped), passed, failed, skipped);
}

// Include untracked files, fixtures, lockfiles and directory membership without reading
// their contents. A link, special file, changing tree or excessive scan is a cache miss.
export async function inputSnapshot(cwd: string, signal?: AbortSignal) {
	const hash = createHash("sha256");
	// Track common runner settings without enumerating the process environment.
	hash.update(
		JSON.stringify(
			[
				"SEED",
				"TEST_SEED",
				"FUZZ_SEED",
				"RUNS",
				"ITERATIONS",
				"TRIALS",
				"PYTHONHASHSEED",
				"NODE_ENV",
				"TZ",
				"LANG",
				"LC_ALL",
				"CI",
			].map((key) => process.env[key]),
		),
	);
	let entries = 0;
	const pending = [cwd];
	try {
		while (pending.length) {
			const path = pending.pop();
			if (!path) break;
			signal?.throwIfAborted();
			const names = [];
			for await (const entry of await opendir(path)) {
				signal?.throwIfAborted();
				// The scoped Bash tool owns these directories inside the write root. They are
				// tool scratch space, not inputs, so they neither count nor invalidate a run.
				if (entry.isDirectory() && entry.name.startsWith(workspaceTempPrefix)) continue;
				if (!entry.isFile() && !entry.isDirectory()) return;
				if (++entries > 8192) return;
				names.push(entry.name);
			}
			for (const name of names.sort()) {
				signal?.throwIfAborted();
				const file = join(path, name);
				const info = await lstat(file, { bigint: true });
				hash.update(JSON.stringify([file, String(info.dev), String(info.ino), String(info.mode)]));
				if (info.isDirectory()) pending.push(file);
				else if (info.isFile()) hash.update(`${[info.size, info.mtimeNs, info.ctimeNs].join(":")}\n`);
				else return;
			}
		}
		return hash.digest("hex");
	} catch {
		signal?.throwIfAborted();
		// Missing, concurrently changed or unreadable inputs cannot authorize reuse.
		return;
	}
}
