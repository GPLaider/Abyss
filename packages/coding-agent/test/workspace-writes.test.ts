import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createEditTool } from "../src/core/tools/edit.ts";
import { WorkspaceWrites } from "../src/core/tools/workspace-writes.ts";
import { createWriteTool } from "../src/core/tools/write.ts";

let base: string;
let cwd: string;
let root: string;
let writes: WorkspaceWrites;
beforeEach(() => {
	base = realpathSync(mkdtempSync(join(tmpdir(), "workspace-scope-")));
	cwd = join(base, "project");
	root = join(cwd, "work");
	mkdirSync(root, { recursive: true });
	writes = new WorkspaceWrites(cwd, "work");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

it("uses the actual tool path resolver before approval and in the file mutation queue", async () => {
	const write = createWriteTool(cwd, { operations: writes.writer });
	const edit = createEditTool(cwd, { operations: writes.edit });
	const path = "@work/nested/file";
	writes.beforeApproval(path);
	await write.execute("1", { path, content: "one two" });
	await edit.execute("2", {
		path,
		edits: [
			{ oldText: "one", newText: "하나" },
			{ oldText: "two", newText: "둘" },
		],
	});
	expect(readFileSync(join(root, "nested/file"), "utf8")).toBe("하나 둘");
	for (const s of [
		"work/../target",
		"@../target",
		"work-other/target",
		`file://${join(cwd, "target")}`,
		join(base, "target"),
	]) {
		expect(() => writes.beforeApproval(s)).toThrow();
		await expect(write.execute("3", { path: s, content: "outside" })).rejects.toThrow();
	}
	expect(existsSync(join(cwd, "target"))).toBe(false);
	expect(existsSync(join(cwd, "work-other"))).toBe(false);
	expect(() => new WorkspaceWrites(cwd, "..")).toThrow();
	expect(() => new WorkspaceWrites(cwd, "")).toThrow();
});

it.skipIf(process.platform === "win32")(
	"revalidates links, shared files and changes during permission dialogs",
	async () => {
		const target = join(base, "keep");
		writeFileSync(target, "unchanged");
		const path = join(root, "file");
		writes.beforeApproval(path);
		symlinkSync(target, path);
		symlinkSync(base, join(root, "dir"));
		symlinkSync(join(base, "new"), join(root, "dangling"));
		linkSync(target, join(root, "alias"));
		for (const p of [path, join(root, "dir/keep"), join(root, "dangling"), join(root, "alias")]) {
			await expect(writes.writer.writeFile(p, "bad")).rejects.toThrow();
			expect(() => writes.beforeApproval(p)).toThrow();
		}
		expect(readFileSync(target, "utf8")).toBe("unchanged");
		expect(existsSync(join(base, "new"))).toBe(false);
		renameSync(root, join(cwd, "moved"));
		mkdirSync(root);
		expect(() => writes.beforeApproval("work/replaced")).toThrow();
	},
);

const supported = process.platform === "darwin" || (process.platform === "linux" && existsSync("/usr/bin/bwrap"));
it.runIf(supported)("confines shell descendants and removes its own temporary files", async () => {
	const runner = writes.shell(base);
	const chunks: Buffer[] = [];
	const opts = { onData: (data: Buffer) => chunks.push(data) };
	const ok = await runner.exec('printf hello > work/data && printf tmp > "$TMPDIR/mine" && echo "$TMPDIR"', cwd, opts);
	expect(ok.exitCode, Buffer.concat(chunks).toString()).toBe(0);
	const temp = Buffer.concat(chunks).toString().trim();
	expect(temp.startsWith(`${root}/.abyss-tmp-`)).toBe(true);
	expect(existsSync(temp)).toBe(false);
	expect(readFileSync(join(root, "data"), "utf8")).toBe("hello");
	for (const command of [
		"echo unexpected > outside",
		'node -e \'require("node:fs").writeFileSync("../other","unexpected")\'',
	]) {
		const denied = await runner.exec(command, cwd, opts);
		expect(denied.exitCode).not.toBe(0);
	}
	expect(existsSync(join(cwd, "outside"))).toBe(false);
	expect(existsSync(join(base, "other"))).toBe(false);
});
