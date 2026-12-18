import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

export type Approval = boolean | "repeat";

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
