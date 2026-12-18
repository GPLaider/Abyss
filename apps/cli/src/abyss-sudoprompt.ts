import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { Type } from "@abyss/providers";
import { Value } from "typebox/value";
import { defaultResponseGuidance, defaultSudoPromptTemplate } from "./abyss-guidelines.ts";
import { savePrivate } from "./abyss-keys.ts";
import { abyssHome, read } from "./abyss-profiles.ts";

export type SudoPromptMode = "append" | "replace";

export interface SudoPromptOverride {
	file?: string;
	mode?: SudoPromptMode;
}

export interface SudoPromptState {
	active: boolean;
	mode: SudoPromptMode;
	text: string;
	source: "default" | "saved" | "file";
	path?: string;
}

export interface SudoPromptDialogs {
	select(title: string, items: string[]): Promise<string | undefined>;
	editor(title: string, prefill: string): Promise<string | undefined>;
	external(prefill: string): Promise<string | undefined>;
}

export interface SudoPromptDialogResult {
	changed: boolean;
	state: SudoPromptState;
	message?: string;
	preview?: string;
}

const MAX_PROMPT_BYTES = 131072;
const metaSchema = Type.Object(
	{
		mode: Type.Union([Type.Literal("append"), Type.Literal("replace")]),
	},
	{ additionalProperties: false },
);

export function isSudoPromptMode(value: unknown): value is SudoPromptMode {
	return value === "append" || value === "replace";
}

export function sudoPromptFilePath(home = abyssHome()): string {
	return join(home, "sudoprompt.md");
}

export function sudoPromptMetaPath(home = abyssHome()): string {
	return join(home, "sudoprompt.json");
}

export function readPromptFile(filePath: string): string {
	const resolved = resolve(filePath);
	let fd: number;
	try {
		fd = openSync(resolved, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ELOOP") {
			throw new Error("시스템 프롬프트 파일에는 심볼릭 링크를 사용할 수 없습니다.");
		}
		throw new Error("시스템 프롬프트 파일을 읽지 못했습니다.");
	}
	try {
		const info = fstatSync(fd);
		if (!info.isFile()) throw new Error("시스템 프롬프트 경로는 일반 파일이어야 합니다.");
		if (info.size > MAX_PROMPT_BYTES) throw new Error("시스템 프롬프트는 128 KiB를 초과할 수 없습니다.");
		const text = readFileSync(fd, "utf8").trim();
		if (!text) throw new Error("시스템 프롬프트 내용이 비어 있습니다.");
		return text;
	} finally {
		closeSync(fd);
	}
}

function readSavedMode(home: string): SudoPromptMode | undefined {
	const path = sudoPromptMetaPath(home);
	if (!existsSync(path)) return undefined;
	const data = read(path);
	if (!Value.Check(metaSchema, data)) throw new Error("sudoprompt.json 설정이 올바르지 않습니다.");
	return data.mode;
}

export function loadSudoPrompt(home = abyssHome(), override?: SudoPromptOverride): SudoPromptState {
	const savedMode = readSavedMode(home);
	if (override?.file) {
		const filePath = resolve(override.file);
		return {
			active: true,
			mode: override.mode ?? savedMode ?? "replace",
			text: readPromptFile(filePath),
			source: "file",
			path: filePath,
		};
	}
	const savedPath = sudoPromptFilePath(home);
	if (existsSync(savedPath)) {
		return {
			active: true,
			mode: override?.mode ?? savedMode ?? "append",
			text: readPromptFile(savedPath),
			source: "saved",
			path: savedPath,
		};
	}
	return {
		active: false,
		mode: override?.mode ?? savedMode ?? "append",
		text: defaultResponseGuidance,
		source: "default",
	};
}

export function saveSudoPrompt(rawText: string, mode: SudoPromptMode, home = abyssHome()): SudoPromptState {
	const text = rawText.trim();
	if (!text) throw new Error("시스템 프롬프트 내용이 비어 있습니다.");
	if (Buffer.byteLength(text, "utf8") > MAX_PROMPT_BYTES) {
		throw new Error("시스템 프롬프트는 128 KiB를 초과할 수 없습니다.");
	}
	mkdirSync(home, { recursive: true, mode: 0o700 });
	const filePath = sudoPromptFilePath(home);
	savePrivate(filePath, `${text}\n`);
	savePrivate(sudoPromptMetaPath(home), JSON.stringify({ mode }, null, 2));
	return {
		active: true,
		mode,
		text,
		source: "saved",
		path: filePath,
	};
}

export function setSudoPromptMode(mode: SudoPromptMode, home = abyssHome()): SudoPromptState {
	mkdirSync(home, { recursive: true, mode: 0o700 });
	savePrivate(sudoPromptMetaPath(home), JSON.stringify({ mode }, null, 2));
	return loadSudoPrompt(home);
}

export function resetSudoPrompt(home = abyssHome()): SudoPromptState {
	for (const path of [sudoPromptFilePath(home), sudoPromptMetaPath(home)]) {
		if (existsSync(path)) unlinkSync(path);
	}
	return loadSudoPrompt(home);
}

export function describeSudoPrompt(state: SudoPromptState): string {
	const modeLabel = state.mode === "replace" ? "replace" : "append";
	if (!state.active) return `기본값 (${modeLabel})`;
	const lines = state.text.split("\n").length;
	const sourceLabel = state.source === "file" ? "파일 지정" : "사용자 지정";
	return `${sourceLabel} · ${modeLabel} · ${lines}줄 · ${state.text.length}자`;
}

export async function runSudoPromptDialog(
	dialogs: SudoPromptDialogs,
	home = abyssHome(),
	query = "",
	override?: SudoPromptOverride,
): Promise<SudoPromptDialogResult> {
	const current = loadSudoPrompt(home, override);
	const cmd = query.trim().toLowerCase();

	const saveEdited = (edited: string | undefined): SudoPromptDialogResult => {
		if (edited === undefined) return { changed: false, state: current };
		const trimmed = edited.trim();
		if (!trimmed) {
			const reset = resetSudoPrompt(home);
			return { changed: true, state: reset, message: "빈 내용으로 저장해 기본 시스템 프롬프트로 복원했습니다." };
		}
		const saved = saveSudoPrompt(trimmed, current.mode, home);
		return { changed: true, state: saved, message: `SudoPrompt 저장 완료 · ${describeSudoPrompt(saved)}` };
	};

	const prefill = current.active ? current.text : defaultSudoPromptTemplate;
	if (cmd === "edit") {
		const edited = await dialogs.editor(
			`SudoPrompt 편집 · ${describeSudoPrompt(current)} · Ctrl+G 외부 에디터`,
			prefill,
		);
		return saveEdited(edited);
	}
	if (cmd === "external" || cmd === "editor") {
		const edited = await dialogs.external(prefill);
		return saveEdited(edited);
	}
	if (cmd === "replace" || cmd === "append") {
		const next = setSudoPromptMode(cmd, home);
		return {
			changed: true,
			state: next,
			message: `SudoPrompt 모드 변경 · ${cmd === "replace" ? "전체 교체 (replace)" : "기본에 추가 (append)"}`,
		};
	}
	if (cmd === "reset") {
		const next = resetSudoPrompt(home);
		return { changed: true, state: next, message: "SudoPrompt를 기본값으로 초기화했습니다." };
	}
	if (cmd === "show" || cmd === "view") {
		return { changed: false, state: current, preview: current.text };
	}

	const editOption = current.active
		? "프롬프트 편집 (인라인 창 · Ctrl+G 외부 에디터)"
		: "프롬프트 편집 (기본값 창 열기 · Ctrl+G 외부 에디터)";
	const externalOption = "외부 에디터로 바로 열기 ($EDITOR)";
	const nextMode: SudoPromptMode = current.mode === "replace" ? "append" : "replace";
	const modeOption = `적용 모드 전환 · 현재: ${current.mode === "replace" ? "전체 교체 (replace)" : "기본에 추가 (append)"} → ${nextMode}`;
	const viewOption = "현재 시스템 프롬프트 미리보기";
	const resetOption = "기본값으로 초기화";

	const items = [editOption, externalOption, modeOption, viewOption, ...(current.active ? [resetOption] : [])];
	const choice = await dialogs.select(`SudoPrompt · ${describeSudoPrompt(current)}`, items);
	if (!choice) return { changed: false, state: current };
	if (choice === editOption) {
		const edited = await dialogs.editor(
			`SudoPrompt 편집 · ${describeSudoPrompt(current)} · Ctrl+G 외부 에디터`,
			prefill,
		);
		return saveEdited(edited);
	}
	if (choice === externalOption) {
		const edited = await dialogs.external(prefill);
		return saveEdited(edited);
	}
	if (choice === modeOption) {
		const next = setSudoPromptMode(nextMode, home);
		return {
			changed: true,
			state: next,
			message: `SudoPrompt 모드 변경 · ${nextMode === "replace" ? "전체 교체 (replace)" : "기본에 추가 (append)"}`,
		};
	}
	if (choice === viewOption) {
		return { changed: false, state: current, preview: current.text };
	}
	if (choice === resetOption) {
		const next = resetSudoPrompt(home);
		return { changed: true, state: next, message: "SudoPrompt를 기본값으로 초기화했습니다." };
	}
	return { changed: false, state: current };
}
