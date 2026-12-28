import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { SessionManager } from "@abyss/coding-agent";

export type Approval = boolean | "repeat";

const scopeEntry = "abyss.writeRoot";

/** Opt-in escape hatch to disable workspace write-scope restrictions and shell sandboxing. */
export function isWriteScopeDisabled(flag = false, env: NodeJS.ProcessEnv = process.env): boolean {
	if (flag) return true;
	const raw = env.ABYSS_NO_WRITE_SCOPE?.trim().toLowerCase();
	return raw === "1" || raw === "true" || raw === "yes";
}

function nested(parent: string, child: string) {
	const rel = relative(parent, child);
	return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

/** A resumed conversation can be narrowed, but cannot lose its original write boundary. */
export function workspaceWriteRoot(manager: SessionManager, ...requested: (string | undefined)[]) {
	const cwd = realpathSync(manager.getCwd());
	let root = cwd;
	const saved = new Set<string>();
	for (const entry of manager.getEntries()) {
		if (entry.type !== "custom" || entry.customType !== scopeEntry) continue;
		if (typeof entry.data !== "string" || isAbsolute(entry.data))
			throw new Error("저장된 쓰기 폴더가 잘못되었습니다.");
		saved.add(entry.data);
	}
	for (const path of [...saved, process.env.ABYSS_WRITE_ROOT, ...requested]) {
		if (path === undefined) continue;
		if (!path.trim()) throw new Error("쓰기 폴더 설정이 잘못되었습니다.");
		const candidate = resolve(cwd, path);
		if (
			!nested(cwd, candidate) ||
			(!nested(root, candidate) && !nested(candidate, root)) ||
			!statSync(candidate, { throwIfNoEntry: false })?.isDirectory() ||
			realpathSync(candidate) !== candidate
		) {
			throw new Error("쓰기 폴더는 기존 작업 범위 안에 있는 실제 디렉터리여야 합니다.");
		}
		if (nested(root, candidate)) root = candidate;
	}
	const bounded = relative(cwd, root);
	if (root === resolve(root, "..")) throw new Error("파일시스템 루트는 쓰기 폴더로 사용할 수 없습니다.");
	if (bounded && !saved.has(bounded)) {
		manager.appendCustomEntry(scopeEntry, bounded);
	}
	return root;
}

// A repeated grant covers the same edit to an existing in-workspace file.
// Never generalize a shell command or a model request to the entire tool.
export function fileGrant(cwd: string, name: string, args: unknown) {
	if (
		(name !== "edit" && name !== "write") ||
		!args ||
		typeof args !== "object" ||
		!("path" in args) ||
		typeof args.path !== "string"
	)
		return;
	const path = resolve(cwd, args.path);
	const rel = relative(cwd, path);
	if (
		!rel ||
		isAbsolute(rel) ||
		rel === ".." ||
		rel.startsWith(`..${sep}`) ||
		args.path.startsWith("~") ||
		args.path.startsWith("@")
	)
		return;
	try {
		if (realpathSync(path) !== path) return;
	} catch {
		// Missing or inaccessible paths are eligible only for a one-time approval.
		return;
	}
	return createHash("sha256")
		.update(JSON.stringify([name, path, args]))
		.digest("hex");
}
