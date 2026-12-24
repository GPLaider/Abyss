import {
	type AgentSession,
	type AgentSessionRuntimeHost,
	KeybindingsManager,
	type SessionManager,
} from "@abyss/coding-agent";
import type { EditorOptions, EditorTheme, TUI } from "@abyss/pi-tui";
import { AbyssTurnStatus, formatAbyssStatus } from "./abyss-status.ts";
import { paintAbyssBorder } from "./view/chrome/abyss-welcome.ts";
import { StepEditor } from "./view/editor/step-editor.ts";

const placeholder = "메시지 입력  ·  / 명령어  ·  @ 파일  ·  ! 셸";

export class AbyssEditor extends StepEditor {
	suggestion = "";
	onActivity?: () => void;
	private readonly bindings: KeybindingsManager;

	constructor(tui: TUI, style: EditorTheme, bindings = new KeybindingsManager(), options: EditorOptions = {}) {
		super(tui, style, bindings, { ...options, placeholder });
		this.bindings = bindings;
		this.borderColor = paintAbyssBorder;
	}

	override render(width: number) {
		this.placeholder =
			this.suggestion && !this.getText() && !this.isShowingAutocomplete() ? `Tab  ${this.suggestion}` : placeholder;
		return super.render(width);
	}

	override handleInput(data: string) {
		const ghost = this.suggestion;
		this.suggestion = "";
		this.onActivity?.();
		if (ghost && !this.getText() && !this.isShowingAutocomplete()) {
			if (this.bindings.matches(data, "tui.input.tab")) {
				this.insertTextAtCursor(ghost);
				return;
			}
			if (this.bindings.matches(data, "app.interrupt")) return;
		}
		super.handleInput(data);
	}
}

export interface AbyssModels {
	refs(): string[];
	pick(
		dialogs: {
			select(title: string, items: string[]): Promise<string | undefined>;
			secret(title: string): Promise<string | undefined>;
			input?(title: string, placeholder?: string): Promise<string | undefined>;
		},
		query?: string,
	): Promise<string | undefined>;
}

export interface AbyssSudoPrompt {
	status(): string;
	manage(
		dialogs: {
			select(title: string, items: string[]): Promise<string | undefined>;
			editor(title: string, prefill: string): Promise<string | undefined>;
			external(prefill: string): Promise<string | undefined>;
		},
		query?: string,
	): Promise<{ message?: string; preview?: string } | undefined>;
}

export interface AbyssPersistent {
	enabled(): boolean;
	status(): string;
	toggle(query?: string): Promise<string>;
}

interface Surface {
	selectApproval?(title: string, choices: string[], signal?: AbortSignal): Promise<string | undefined>;
	confirm(title: string, text: string, signal?: AbortSignal): Promise<boolean>;
	status(text: string): void;
	notice(text: string): void;
	redraw(): void;
}
type Predictor = (manager: SessionManager, signal: AbortSignal) => Promise<string>;

function safeText(text: string) {
	return text.replace(/[\p{Cc}\p{Cf}]/gu, " ");
}

function field(data: unknown, key: string) {
	if (!data || typeof data !== "object") return "";
	const value: unknown = Object.getOwnPropertyDescriptor(data, key)?.value;
	return typeof value === "string" ? value : "";
}

export function approvalPreview(name: string, args: unknown) {
	const sample = (text: string) => {
		const chars = Array.from(text.slice(0, 321));
		return safeText(chars.slice(0, 160).join("")) + (chars.length > 160 ? " …(생략)" : "");
	};
	const file = safeText(field(args, "path"));
	if (name === "write") {
		const content = field(args, "content");
		return `파일 쓰기 · ${file} · ${content.split("\n").length}줄 · ${Buffer.byteLength(content)}바이트\n${sample(content)}`;
	}
	if (name === "edit") {
		const edits: unknown[] =
			args && typeof args === "object" && "edits" in args && Array.isArray(args.edits) ? args.edits : [args];
		return [
			`파일 수정 · ${file} · ${edits.length}곳`,
			...edits.slice(0, 2).map((e) => `− ${sample(field(e, "oldText"))}\n+ ${sample(field(e, "newText"))}`),
			...(edits.length > 2 ? ["나머지 변경 생략"] : []),
		].join("\n");
	}
	if (name === "bash") return `셸 명령\n${safeText(JSON.stringify(field(args, "command")))}`;
	return `독립 검토 요청\n${sample(field(args, "task"))}`;
}

/** Adds Abyss-only actions after the full host installs its native handlers. */
export class AbyssControls {
	private surface?: Surface;
	models?: AbyssModels;
	sudoPrompt?: AbyssSudoPrompt;
	persistent?: AbyssPersistent;
	revoke?: () => void;
	verification?: (session: AgentSession) => string | undefined;
	private yolo: boolean;
	private readonly predict?: Predictor;
	private pending?: AbortController;
	private readonly jobs = new Set<Promise<void>>();
	private detach?: () => void;
	private dialog = false;

	constructor(yolo: boolean, predict?: Predictor) {
		this.yolo = yolo;
		this.predict = predict;
	}

	configureKeys(keys: KeybindingsManager) {
		const custom = keys.getUserBindings();
		if (
			process.platform !== "win32" &&
			custom["app.message.followUp"] === undefined &&
			!Object.values(keys.getEffectiveConfig()).some(
				(value) => value === "alt+q" || (Array.isArray(value) && value.includes("alt+q")),
			)
		) {
			keys.setUserBindings({ ...custom, "app.message.followUp": "alt+q" });
		}
	}

	async approve(name: string, args: unknown, signal?: AbortSignal, repeatable = false): Promise<boolean | "repeat"> {
		if (!this.surface || this.dialog || signal?.aborted) return false;
		if (this.yolo) return true;
		this.dialog = true;
		try {
			const preview = approvalPreview(name, args);
			if (repeatable && this.surface.selectApproval) {
				const once = "한 번 허용";
				const repeat = "현재 세션에서 같은 파일의 동일 작업을 10분간 허용";
				const choice = await this.surface.selectApproval(
					`작업을 허용할까요?\n${preview}`,
					["거절", once, repeat],
					signal,
				);
				return choice === repeat ? "repeat" : choice === once;
			}
			return await this.surface.confirm("이번 작업을 허용할까요?", preview, signal);
		} finally {
			this.dialog = false;
		}
	}

	private async mode(enabled: boolean, session: AgentSession) {
		const ui = this.surface;
		if (!ui || this.dialog) return;
		if (!session.isIdle) {
			ui.notice("현재 작업을 마치거나 중단한 후 권한을 변경하세요.");
			return;
		}
		if (enabled && !this.yolo) {
			this.dialog = true;
			try {
				if (
					!(await ui.confirm(
						"YOLO 모드를 켤까요?",
						"이 세션에서 확인 없이 셸 명령과 파일 변경을 허용합니다. 쓰기 범위는 유지되며 네트워크와 파일 읽기는 제한되지 않습니다.",
					))
				)
					return;
			} finally {
				this.dialog = false;
			}
		}
		if (ui !== this.surface || !session.isIdle) return;
		this.revoke?.();
		this.yolo = enabled;
		ui.status("");
		ui.notice(
			enabled
				? "YOLO 모드입니다. 확인 없이 셸 명령과 파일 변경을 실행합니다."
				: "파일 변경, 셸 명령, 독립 검토 전에 승인을 요청합니다.",
		);
	}

	permissionLabel(): "Ask" | "YOLO" {
		return this.yolo ? "YOLO" : "Ask";
	}

	isPersistent(): boolean {
		return this.persistent?.enabled() ?? false;
	}

	private async handlePersistent(query: string | undefined, session: AgentSession) {
		if (!this.surface || !this.persistent || this.dialog) return;
		if (query?.trim().toLowerCase() === "status") {
			this.surface.notice(`Persistent 모드 · ${this.persistent.status()}`);
			return;
		}
		if (!session.isIdle) {
			this.surface.notice("현재 작업을 마치거나 중단한 후 Persistent 모드를 변경하세요.");
			return;
		}
		const ui = this.surface;
		try {
			ui.notice(await this.persistent.toggle(query));
		} catch (error) {
			ui.notice(error instanceof Error ? error.message : String(error));
		}
		ui.redraw();
	}

	bind(editor: AbyssEditor, host: AgentSessionRuntimeHost, ui: Surface) {
		this.surface = ui;
		const cancel = () => {
			this.pending?.abort();
			editor.suggestion = "";
		};
		editor.onActivity = cancel;
		const submit = editor.onSubmit;
		editor.onSubmit = (value) => {
			const cmd = value.trim();
			if (cmd === "/ask" || cmd === "/yolo") return this.mode(cmd === "/yolo", host.session);
			if (cmd === "/persistent" || cmd.startsWith("/persistent ")) {
				const query = cmd === "/persistent" ? undefined : cmd.slice("/persistent".length);
				void this.handlePersistent(query, host.session);
				return;
			}
			if (cmd === "/help") {
				ui.notice(
					"Tab 제안 수락 · Enter 전송 또는 작업 중 지시 · Esc 중단 · Shift+Tab 권한 전환 · /sudoprompt 시스템 프롬프트 편집 · /persistent Persistent 모드 전환 · /model 모델 선택 · /connect 공급자·API 키 연결 · /ask 승인 요청 · /yolo 자동 승인 · /hotkeys 단축키 · /session 세션 정보 · /exit 종료",
				);
				return;
			}
			return submit?.(value);
		};
		editor.onAction("app.thinking.cycle", () => {
			void this.mode(!this.yolo, host.session);
		});
		let timer: ReturnType<typeof setInterval> | undefined;
		const stop = () => {
			clearInterval(timer);
			cancel();
		};
		const attach = (session: AgentSession) => {
			ui.status("");
			let tracker = new AbyssTurnStatus();
			const refresh = () => ui.status(safeText(formatAbyssStatus(tracker.snapshot())));
			return session.subscribe((event) => {
				switch (event.type) {
					case "agent_start":
						stop();
						tracker = new AbyssTurnStatus();
						refresh();
						timer = setInterval(refresh, 500);
						break;
					case "turn_start":
					case "message_update":
					case "tool_execution_start":
					case "tool_execution_end":
						tracker.onEvent(event);
						break;
					case "message_end":
						if (event.message.role === "assistant")
							tracker.onEvent({ type: "message_end", message: event.message });
						break;
					case "agent_end":
						stop();
						ui.status("");
						break;
					case "agent_settled": {
						stop();
						ui.status("");
						const note = !event.failure && this.verification?.(session);
						if (note) ui.notice(note);
						const last = session.messages.at(-1);
						if (
							!event.failure &&
							this.predict &&
							last?.role === "assistant" &&
							last.stopReason === "stop" &&
							!editor.getText()
						) {
							const controller = new AbortController();
							this.pending = controller;
							const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4500)]);
							const job = this.predict(session.sessionManager, signal)
								.then((text) => {
									if (!signal.aborted && !editor.getText() && !editor.isShowingAutocomplete()) {
										editor.suggestion = text;
										ui.redraw();
									}
								})
								.catch(() => {
									if (!signal.aborted) ui.status("자동완성 제안을 불러오지 못했습니다.");
								})
								.finally(() => this.jobs.delete(job));
							this.jobs.add(job);
						}
						break;
					}
				}
			});
		};
		let sessionId = host.session.sessionManager.getSessionId();
		let off = attach(host.session);
		const unbind = host.onSessionChange((session) => {
			stop();
			off();
			if (session.sessionManager.getSessionId() !== sessionId) this.yolo = false;
			sessionId = session.sessionManager.getSessionId();
			off = attach(session);
		});
		this.detach = () => {
			stop();
			off();
			unbind();
			editor.onActivity = undefined;
		};
	}

	async settlePrediction() {
		this.pending?.abort();
		await Promise.allSettled(this.jobs);
	}

	async dispose() {
		this.detach?.();
		this.detach = undefined;
		this.surface = undefined;
		await Promise.allSettled(this.jobs);
	}
}
