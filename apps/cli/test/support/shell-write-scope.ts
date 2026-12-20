import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

/**
 * Whether this host can apply the write-scope sandbox the Abyss shell tool requires.
 *
 * Mirrors `confinedShell` in `packages/coding-agent/src/core/tools/workspace-writes.ts`: the
 * launcher can exist and still be unusable (a process already inside a sandbox cannot nest
 * `sandbox-exec`, bubblewrap needs user namespaces). That is a host restriction, not a product
 * failure, so shell-dependent cases skip here and report the skip instead of failing.
 * Packages/** cannot be imported from this app, so the probe is repeated rather than shared.
 */
let probed: boolean | undefined;

export function shellWriteScopeAvailable(): boolean {
	if (probed === undefined) {
		const darwin = process.platform === "darwin";
		const launcher = darwin
			? "/usr/bin/sandbox-exec"
			: ["/usr/bin/bwrap", "/bin/bwrap"].find((path) => existsSync(path));
		const args = darwin
			? ["-p", "(version 1)(allow default)", "/usr/bin/true"]
			: ["--ro-bind", "/", "/", "--", "/bin/true"];
		probed = launcher !== undefined && spawnSync(launcher, args, { stdio: "ignore" }).status === 0;
	}
	return probed;
}
