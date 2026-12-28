import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import product from "../../../package.json" with { type: "json" };

it("runs a fake tool turn and resumes only the requested workspace session across processes", () => {
	const home = mkdtempSync(join(tmpdir(), "abyss-cli-"));
	const entry = fileURLToPath(new URL("../dist/abyss.js", import.meta.url));
	const run = (cwd: string, ...args: string[]) =>
		spawnSync(process.execPath, [entry, ...args], {
			cwd,
			encoding: "utf8",
			env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH, ABYSS_HOME: home, ABYSS_OPENGATEWAY: "1" },
			timeout: 15000,
		});
	try {
		const version = run(home, "--version");
		expect(version.status, version.stderr).toBe(0);
		expect(version.stdout.trim()).toBe(`abyss ${product.version}`);
		const help = run(home, "--help");
		expect(help.status, help.stderr).toBe(0);
		expect(help.stdout).toContain("ABYSS");
		expect(help.stdout).toContain("사용법");
		expect(help.stdout).toContain("--no-write-scope");
		expect(help.stdout).toContain("ABYSS_NO_WRITE_SCOPE");
		expect(help.stdout).not.toMatch(/Interactive:|Usage:|accepts a suggestion/);
		expect(help.stdout).toContain(" ● ");
		expect(help.stdout).not.toMatch(/Step Code|STEP CODE/);
		const first = run(home, "hello");
		expect(first.status, first.stderr).toBe(0);
		expect(first.stdout.trim()).toBe("Fake turn 1: hello");
		const id = first.stderr.match(/^세션: (\S+)$/m)?.[1];
		if (!id) throw new Error("Missing session ID");
		const other = join(home, "other");
		mkdirSync(other);
		expect(run(other, "--resume", id, "wrong workspace").status).toBe(1);
		expect(run(home, "--resume", "unknown", "missing").status).toBe(1);
		const resumed = run(home, "--resume", id, "again");
		expect(resumed.status, resumed.stderr).toBe(0);
		expect(resumed.stdout.trim()).toBe("Fake turn 2: again");
		expect(resumed.stderr).toContain(`세션: ${id}`);
		expect(readdirSync(join(home, "sessions"))).toHaveLength(1);
		expect(run(home, "acp", "--home", "relative").stderr).toContain("절대 경로");
		expect(run(home, "acp", "example").stdout.trim()).toBe("Fake turn 1: acp example");
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}, 75000);
