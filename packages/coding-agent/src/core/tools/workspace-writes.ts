import { spawnSync } from "node:child_process";
import { constants, existsSync, lstatSync, realpathSync, type Stats } from "node:fs";
import { access, mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { childEnvironment } from "@abyss/agent-core";
import { getShellConfig, getShellEnv, type ShellConfig } from "../../utils/shell.ts";
import { type BashOperations, createLocalShellOperations } from "./bash.ts";
import type { EditOperations } from "./edit.ts";
import { resolveToCwd } from "./path-utils.ts";
import type { WriteOperations } from "./write.ts";

/** Prefix of the per-call temp directory the scoped Bash tool creates inside its write root. */
export const workspaceTempPrefix = ".abyss-tmp-";

const macProfile = [
	"(version 1)",
	"(allow default)",
	"(deny file-write*)",
	'(allow file-write* (subpath (param "WRITE_ROOT")) (literal "/dev/null"))',
].join("\n");

const writeScopeUnavailable =
	"이 환경에서 셸 쓰기 범위를 강제할 수 없습니다. macOS sandbox-exec 또는 Linux bubblewrap을 실제로 실행할 수 있어야 하며, 이미 샌드박스 안에서 실행 중이면 중첩할 수 없습니다.";

function macSandboxLauncher() {
	const probe = spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"], {
		stdio: "ignore",
		env: childEnvironment(),
	});
	return probe.status === 0 ? "/usr/bin/sandbox-exec" : undefined;
}

function linuxBubblewrapLauncher() {
	const launcher = ["/usr/bin/bwrap", "/bin/bwrap"].find((path) => existsSync(path));
	if (!launcher) return undefined;
	// User namespaces can be unavailable inside a container, so probe an actual confined run.
	const probe = spawnSync(launcher, ["--ro-bind", "/", "/", "--", "/bin/true"], {
		stdio: "ignore",
		env: childEnvironment(),
	});
	return probe.status === 0 ? launcher : undefined;
}

let launcherProbed = false;
let scopeLauncher: string | undefined;

// The probe spawns a process, so it runs once per host and the result is kept.
function writeScopeLauncher(): string | undefined {
	if (!launcherProbed) {
		scopeLauncher =
			process.platform === "darwin"
				? macSandboxLauncher()
				: process.platform === "linux"
					? linuxBubblewrapLauncher()
					: undefined;
		launcherProbed = true;
	}
	return scopeLauncher;
}

/**
 * Whether this host can apply the write-scope sandbox right now. The launcher can exist but
 * still be unusable — `sandbox-exec` nested inside an existing sandbox, bubblewrap without
 * user namespaces — which would otherwise turn every shell call into an opaque non-zero exit.
 */
export function shellWriteScopeAvailable(): boolean {
	return writeScopeLauncher() !== undefined;
}

function confinedShell(root: string, cwd: string): ShellConfig {
	const launcher = writeScopeLauncher();
	if (!launcher) throw new Error(writeScopeUnavailable);
	const { shell, args } = getShellConfig();
	if (process.platform === "darwin") {
		return { shell: launcher, args: ["-D", `WRITE_ROOT=${root}`, "-p", macProfile, shell, ...args] };
	}
	return {
		shell: launcher,
		args: [
			"--die-with-parent",
			"--ro-bind",
			"/",
			"/",
			"--dev",
			"/dev",
			"--ro-bind",
			"/proc",
			"/proc",
			"--bind",
			root,
			root,
			"--chdir",
			cwd,
			"--",
			shell,
			...args,
		],
	};
}

function within(root: string, path: string) {
	const rel = relative(root, path);
	return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function sameFile(left: Stats, right: Stats) {
	return left.dev === right.dev && left.ino === right.ino;
}

function rejected(): never {
	throw new Error("쓰기 범위를 벗어났거나 링크·특수 파일입니다. 지정된 작업 폴더 안의 일반 파일을 사용하세요.");
}

/** Only enabled by a host that supplies a workspace policy. The scope cannot be enlarged by approval. */
export class WorkspaceWrites {
	readonly root: string;
	private readonly identity: Stats;
	private readonly cwd: string;
	private readonly physicalCwd: string;

	constructor(cwd: string, writeRoot: string) {
		if (!writeRoot.trim()) throw new Error("쓰기 폴더가 비어 있습니다.");
		this.cwd = resolve(cwd);
		this.physicalCwd = realpathSync(this.cwd);
		const path = this.physical(resolveToCwd(writeRoot, this.cwd));
		if (!within(this.physicalCwd, path) || path === resolve(path, "..")) rejected();
		this.root = realpathSync(path);
		this.identity = lstatSync(this.root);
		if (!this.identity.isDirectory() || this.root !== path) rejected();
	}

	private physical(path: string) {
		return within(this.cwd, path) ? resolve(this.physicalCwd, relative(this.cwd, path)) : path;
	}

	private checkRoot() {
		if (realpathSync(this.root) !== this.root || !sameFile(this.identity, lstatSync(this.root))) rejected();
	}

	// Reject dangling links as well as live links. A missing suffix is legal for write.
	private check(absolute: string, directory = false) {
		this.checkRoot();
		const target = this.physical(absolute);
		if (!within(this.root, target) || (!directory && target === this.root)) rejected();
		let path = this.root;
		for (const part of relative(path, target).split(sep).filter(Boolean)) {
			path = join(path, part);
			const info = lstatSync(path, { throwIfNoEntry: false });
			if (!info) break;
			if (directory || path !== target) {
				if (!info.isDirectory()) rejected();
			} else if (!info.isFile() || info.nlink !== 1) rejected();
		}
		return target;
	}

	beforeApproval(raw: string) {
		this.check(resolveToCwd(raw, this.cwd));
	}

	// Recheck after the file mutation queue and any host dialog. Never open with O_TRUNC
	// until the opened descriptor has been matched to the current in-scope directory entry.
	private async file(absolute: string, write: boolean, create: boolean) {
		const path = this.check(absolute);
		const flags = constants.O_NOFOLLOW | constants.O_NONBLOCK | (write ? constants.O_WRONLY : constants.O_RDONLY);
		const missing = create && !lstatSync(path, { throwIfNoEntry: false });
		const file = await open(path, missing ? flags | constants.O_CREAT | constants.O_EXCL : flags, 0o666);
		try {
			const info = await file.stat();
			if (!info.isFile() || info.nlink !== 1 || !sameFile(info, lstatSync(this.check(path)))) rejected();
			return file;
		} catch (error) {
			await file.close();
			throw error;
		}
	}

	private async write(path: string, content: string, create: boolean) {
		const file = await this.file(path, true, create);
		try {
			await file.truncate(0);
			await file.writeFile(content, "utf8");
		} finally {
			await file.close();
		}
	}

	readonly edit: EditOperations = {
		access: async (path) => access(this.check(path), constants.R_OK | constants.W_OK),
		readFile: async (path) => {
			const file = await this.file(path, false, false);
			try {
				return await file.readFile();
			} finally {
				await file.close();
			}
		},
		writeFile: (path, content) => this.write(path, content, false),
	};

	readonly writer: WriteOperations = {
		readFile: this.edit.readFile,
		mkdir: async (path) => {
			const target = this.check(path, true);
			await mkdir(target, { recursive: true });
			this.check(target, true);
		},
		writeFile: (path, content) => this.write(path, content, true),
	};

	shell(agentDir?: string): BashOperations {
		const local = createLocalShellOperations("bash", () => confinedShell(this.root, this.physicalCwd), agentDir);
		return {
			exec: async (command, cwd, options) => {
				options.signal?.throwIfAborted();
				this.checkRoot();
				if (realpathSync(cwd) !== this.physicalCwd) rejected();
				const tmp = await mkdtemp(join(this.root, workspaceTempPrefix));
				const created = lstatSync(tmp);
				try {
					const env: NodeJS.ProcessEnv = {
						...(options.env ?? getShellEnv(agentDir)),
						TMPDIR: tmp,
						TMP: tmp,
						TEMP: tmp,
					};
					delete env.BASH_ENV;
					delete env.ENV;
					return await local.exec(command, this.physicalCwd, { ...options, env });
				} finally {
					// Remove the tool-owned temp directory before the root check so a failing check
					// cannot skip cleanup. The same-inode guard keeps the removal safe when the root
					// moved, and the check still reports the changed root afterwards.
					try {
						const entry = lstatSync(tmp, { throwIfNoEntry: false });
						if (entry && sameFile(entry, created)) await rm(tmp, { recursive: true, force: true });
					} finally {
						this.checkRoot();
					}
				}
			},
		};
	}
}
