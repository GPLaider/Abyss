#!/usr/bin/env node

import { isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import { type SessionManager, STEPCODE_VERSION } from "@abyss/coding-agent";
import { contentText } from "@abyss/providers";
import { catalog, refreshCatalog } from "./abyss-catalog.ts";
import { setPersistentEnabled } from "./abyss-persistent.ts";
import { createAbyssSession, createAbyssTurn, withNewSession, withSavedSession } from "./abyss-runtime.ts";
import {
	describeSudoPrompt,
	isSudoPromptMode,
	loadSudoPrompt,
	resetSudoPrompt,
	type SudoPromptOverride,
} from "./abyss-sudoprompt.ts";
import { sessionUsage } from "./abyss-usage.ts";
import { finalVerification } from "./abyss-verification.ts";
import { abyssBanner, BRAND_COLUMNS, whale } from "./shared/abyss-brand.ts";

const usage = `사용법
  abyss [--persistent] [--yolo] [--write-root 폴더] [--no-write-scope] [--model 공급자/모델] [--sudoprompt 파일] [--sudoprompt-mode append|replace] [--usage] [--resume 세션ID] 질문
  abyss -i [--persistent] [--yolo] [--write-root 폴더] [--no-write-scope] [--model 공급자/모델] [--sudoprompt 파일] [--sudoprompt-mode append|replace] [--predict 공급자/모델 | --no-predict] [--resume 세션ID] [질문]
  abyss --usage --resume 세션ID
  abyss --models [--refresh 공급자]
  abyss --sudoprompt-reset
  abyss acp [--home 절대경로] [--write-root 폴더] [--no-write-scope] [--persistent]

Tab 제안 수락 · Enter 전송 또는 추가 지시 · Esc 중단 · /exit 종료
/model 모델 선택 · /connect 공급자·API 키 연결 · /sudoprompt 시스템 프롬프트 편집 · /persistent Persistent 모드 전환 · /hotkeys 단축키
--yolo 또는 /yolo 사용 시 확인 없이 셸 명령과 파일 변경을 실행합니다.
--write-root 폴더 또는 ABYSS_WRITE_ROOT로 파일·셸 쓰기를 작업 폴더의 기존 하위 폴더로 제한합니다.
--no-write-scope 또는 ABYSS_NO_WRITE_SCOPE=1로 파일·셸 쓰기 범위 제한과 셸 샌드박스를 비활성화합니다.
기본 쓰기 범위는 현재 작업 폴더입니다. /ask로 승인 요청을 복원하세요.
기본 모의 모델은 오프라인으로 실행됩니다. 공급자 설정은 providers.json 또는 /connect에서 관리합니다.
저장된 모델로 다시 시작하거나 세션을 재개하면 모델 호출과 자동완성에 요금이 발생할 수 있습니다.
--usage는 이번 작업의 사용량을 표준 오류에 JSON으로 출력합니다.
같은 작업 폴더에서 세션을 재개하세요. ABYSS_HOME 기본값은 ~/.abyss입니다.`;

async function runTurn(
	sessionManager: SessionManager,
	prompt: string,
	model: string | undefined,
	usageFlag: boolean,
	yolo: boolean,
	sudoPrompt?: SudoPromptOverride,
	writeRoot?: string,
	noWriteScope = false,
) {
	const { session, finish, wasDenied } = await createAbyssTurn(
		sessionManager,
		prompt,
		catalog(),
		model,
		undefined,
		"standalone",
		async () => yolo,
		undefined,
		sudoPrompt,
		writeRoot,
		noWriteScope,
	);
	try {
		await session.prompt(prompt, { expandPromptTemplates: false });
		if (wasDenied()) throw new Error("도구 실행에 승인이 필요합니다. 대화형 모드(-i)에서 승인하세요.");
		const last = session.messages.at(-1);
		if (last?.role !== "assistant" || last.stopReason !== "stop") {
			throw new Error(
				last?.role === "assistant"
					? `작업 중단 · ${last.stopReason === "length" ? "출력 한도 초과" : last.stopReason === "aborted" ? "취소됨" : "모델 호출 실패"}`
					: "응답이 없습니다.",
			);
		}
		console.log(contentText(last.content));
		const note = finalVerification(session.messages);
		if (note) console.error(note);
		console.error(`세션: ${sessionManager.getSessionId()}`);
	} finally {
		session.dispose();
		const report = finish();
		if (usageFlag) console.error(JSON.stringify(report));
	}
}

async function main() {
	if (
		process.argv[2] === "acp" &&
		(process.argv.length === 3 ||
			["--home", "--write-root", "--no-write-scope", "--persistent"].includes(process.argv[3]))
	) {
		const { values } = parseArgs({
			args: process.argv.slice(3),
			options: {
				home: { type: "string" },
				"write-root": { type: "string" },
				"no-write-scope": { type: "boolean" },
				persistent: { type: "boolean" },
			},
		});
		const choices = catalog();
		if (values.home !== undefined) {
			if (!isAbsolute(values.home)) throw new Error("ACP 세션 폴더는 절대 경로여야 합니다.");
			process.env.ABYSS_HOME = values.home;
		}
		const { runAcp } = await import("./abyss-acp.ts");
		return runAcp(choices, values["write-root"], !!values.persistent, !!values["no-write-scope"]);
	}
	const { values, positionals } = parseArgs({
		options: {
			yolo: { type: "boolean" },
			"write-root": { type: "string" },
			"no-write-scope": { type: "boolean" },
			interactive: { type: "boolean", short: "i" },
			predict: { type: "string" },
			"no-predict": { type: "boolean" },
			models: { type: "boolean" },
			refresh: { type: "string" },
			model: { type: "string" },
			sudoprompt: { type: "string" },
			"sudoprompt-mode": { type: "string" },
			"sudoprompt-reset": { type: "boolean" },
			usage: { type: "boolean" },
			persistent: { type: "boolean" },
			resume: { type: "string" },
			version: { type: "boolean", short: "v" },
			help: { type: "boolean", short: "h" },
		},
		allowPositionals: true,
	});
	if (values.version) {
		console.log(`abyss ${STEPCODE_VERSION.value}`);
		return;
	}
	if (values["no-predict"] && values.predict !== undefined) throw new Error(usage);
	if (values["sudoprompt-mode"] !== undefined && !isSudoPromptMode(values["sudoprompt-mode"])) {
		throw new Error("--sudoprompt-mode는 append 또는 replace만 지정할 수 있습니다.");
	}
	if (values["sudoprompt-reset"]) {
		const state = resetSudoPrompt();
		console.log(`SudoPrompt 초기화 완료 · ${describeSudoPrompt(state)}`);
		return;
	}
	const sudoPromptOverride: SudoPromptOverride | undefined =
		values.sudoprompt !== undefined || values["sudoprompt-mode"] !== undefined
			? {
					file: values.sudoprompt,
					mode: values["sudoprompt-mode"] as SudoPromptOverride["mode"],
				}
			: undefined;
	if (sudoPromptOverride?.file) loadSudoPrompt(undefined, sudoPromptOverride);

	const chat =
		(values.yolo && !positionals.length) ||
		values["no-predict"] ||
		values.interactive ||
		values.predict !== undefined ||
		(values.persistent && !positionals.length) ||
		(!positionals.length &&
			!values.models &&
			!values.usage &&
			values.refresh === undefined &&
			process.stdin.isTTY &&
			process.stdout.isTTY);
	if (values.help || chat) {
		if (values.help) {
			const width = process.stdout.columns ?? 80;
			const depth = process.stdout.isTTY ? process.stdout.getColorDepth() : 1;
			const mode = depth >= 24 ? "truecolor" : depth >= 8 ? "256color" : "plain";
			const art = width >= BRAND_COLUMNS ? abyssBanner(mode) : whale(width, mode);
			if (art.length) console.log(`${art.join("\n")}\n`);
			console.log("ABYSS\n");
		}
		if (!values.help) {
			if (
				!process.stdin.isTTY ||
				!process.stdout.isTTY ||
				values.usage ||
				values.models ||
				values.refresh !== undefined
			)
				throw new Error("대화형 모드는 터미널에서 대화 옵션과 함께 실행하세요.");
			const { interactive } = await import("./abyss-interactive.ts");
			const cwd = process.cwd();
			const run = (manager: SessionManager) => {
				if (values.persistent) setPersistentEnabled(manager, true);
				return interactive(
					manager,
					positionals.join(" "),
					values.model,
					values["no-predict"] ? null : values.predict,
					!!values.yolo,
					sudoPromptOverride,
					values["write-root"],
					!!values["no-write-scope"],
				);
			};
			if (values.resume !== undefined) return withSavedSession(cwd, values.resume, run);
			return withNewSession(cwd, run);
		}
		console.log(usage);
		return;
	}
	if (values.models || values.refresh !== undefined) {
		if (positionals.length || values.model !== undefined || values.resume !== undefined || values.usage)
			throw new Error(usage);
		if (values.refresh !== undefined) await refreshCatalog(values.refresh);
		const { defaultModel, options, discovery } = catalog();
		console.log(JSON.stringify({ defaultModel, models: options.map((o) => o.value), discovery }));
		return;
	}
	const prompt = positionals.join(" ");
	if (!positionals.length && values.usage && values.resume && values.model === undefined) {
		return withSavedSession(process.cwd(), values.resume, async (manager) =>
			console.log(JSON.stringify(sessionUsage(manager))),
		);
	}
	if (!prompt.trim()) throw new Error(usage);
	const cwd = process.cwd();
	const run = (manager: SessionManager) => {
		if (values.persistent) setPersistentEnabled(manager, true);
		return runTurn(
			manager,
			prompt,
			values.model,
			!!values.usage,
			!!values.yolo,
			sudoPromptOverride,
			values["write-root"],
			!!values["no-write-scope"],
		);
	};
	if (values.resume === undefined) return run(createAbyssSession(cwd));
	return withSavedSession(cwd, values.resume, run);
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
});
