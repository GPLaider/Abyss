import {
	AgentSessionRuntime,
	type CreateAgentSessionRuntimeFactory,
	type SessionManager,
	type SessionStartEvent,
} from "@abyss/coding-agent";
import lockfile from "proper-lockfile";
import { catalog, saveQuickModel } from "./abyss-catalog.ts";
import {
	describePersistent,
	isPersistentEnabled,
	readPersistentState,
	setPersistentEnabled,
} from "./abyss-persistent.ts";
import { pickModel } from "./abyss-picker.ts";
import { predictNext } from "./abyss-prediction.ts";
import { createAbyssTurn, revokeFileGrants, savedModel } from "./abyss-runtime.ts";
import {
	describeSudoPrompt,
	loadSudoPrompt,
	runSudoPromptDialog,
	type SudoPromptOverride,
} from "./abyss-sudoprompt.ts";
import { finalVerification } from "./abyss-verification.ts";
import { AbyssControls, InteractiveMode } from "./ui/index.ts";

export { cleanSuggestion } from "./abyss-prediction.ts";

export async function createInteractiveHost(
	manager: SessionManager,
	model?: string,
	predictor?: string | null,
	yolo = false,
	sudoPromptOverride?: SudoPromptOverride,
	writeRoot?: string,
	noWriteScope = false,
) {
	const choices = catalog();
	const id = predictor === null ? undefined : (predictor ?? choices.explicitPrediction);
	if (id !== undefined && !choices.models.has(id)) throw new Error("자동완성 모델을 사용할 수 없습니다.");
	const selected = model ?? savedModel(manager, choices);
	if (!choices.options.some((o) => o.value === selected))
		throw new Error("대화 모델을 사용할 수 없습니다. --model로 활성 모델을 선택하세요.");
	let activeSudoPromptOverride = sudoPromptOverride;
	const controls = new AbyssControls(
		yolo,
		predictor === null ? undefined : (current, signal) => predictNext(current, catalog(), signal, id),
	);
	const create = (current: SessionManager, modelId?: string, event?: SessionStartEvent) =>
		createAbyssTurn(
			current,
			"",
			catalog(),
			modelId,
			undefined,
			"interactive",
			(name, args, signal, repeatable) => controls.approve(name, args, signal, repeatable),
			event,
			activeSudoPromptOverride,
			writeRoot,
			noWriteScope,
		);
	const first = await create(manager, selected);
	if (model && first.session.model && savedModel(manager, choices) !== selected)
		manager.appendModelChange(first.session.model.provider, first.session.model.id);
	// The entry point already holds the original session lock until shutdown.
	let release: (() => void) | undefined;
	let staged: Awaited<ReturnType<typeof create>> | undefined;
	const replace: CreateAgentSessionRuntimeFactory = async ({ sessionManager: next, sessionStartEvent }) => {
		// A model or sudoprompt switch rebinds the same locked session with a fresh runtime.
		if (staged && staged.session.sessionManager.getSessionFile() === next.getSessionFile()) {
			const result = staged;
			staged = undefined;
			return result;
		}
		release?.();
		release = undefined;
		const file = next.persistNewSessionHeader();
		if (file && file !== manager.getSessionFile()) release = lockfile.lockSync(file);
		try {
			return await create(
				next,
				next.buildSessionContext().model ? undefined : catalog().defaultModel,
				sessionStartEvent,
			);
		} catch (error) {
			release?.();
			release = undefined;
			throw error;
		}
	};
	const host = new AgentSessionRuntime(first.session, first.services, replace);
	controls.revoke = () => revokeFileGrants(host.session);
	controls.verification = (session) => finalVerification(session.messages);
	controls.persistent = {
		enabled: () => isPersistentEnabled(host.session.sessionManager),
		status: () => describePersistent(readPersistentState(host.session.sessionManager)),
		async toggle(query) {
			const arg = query?.trim().toLowerCase() ?? "";
			if (arg === "status")
				return `Persistent 모드 · ${describePersistent(readPersistentState(host.session.sessionManager))}`;
			if (arg !== "" && arg !== "on" && arg !== "off") return "사용법: /persistent [on|off|status]";
			const prior = host.session;
			const current = prior.sessionManager;
			const file = current.getSessionFile();
			if (!file || !prior.isIdle)
				throw new Error("저장된 대화가 대기 중일 때만 Persistent 모드를 변경할 수 있습니다.");
			const currentEnabled = isPersistentEnabled(current);
			const target = arg === "" ? !currentEnabled : arg === "on";
			if (target === currentEnabled)
				return target ? "Persistent 모드는 이미 켜져 있습니다." : "Persistent 모드는 이미 꺼져 있습니다.";
			setPersistentEnabled(current, target);
			const ok = await rebindCurrentSession();
			if (!ok) throw new Error("Persistent 모드 변경을 적용하지 못했습니다.");
			return target
				? "Persistent 모드를 켰습니다. 목표 완료·검증까지 지속 수행하며 24시간 예산과 단계별 시간 리마인더를 활성화합니다."
				: "Persistent 모드를 껐습니다. 이전 작업 예산과 마감 시한이 해제됩니다.";
		},
	};

	async function rebindCurrentSession(ref?: string) {
		const prior = host.session;
		const current = prior.sessionManager;
		const file = current.getSessionFile();
		if (!file || !prior.isIdle) throw new Error("저장된 대화가 대기 중일 때만 변경할 수 있습니다.");
		const targetRef = ref ?? savedModel(current, catalog());
		try {
			staged = await create(current, targetRef, {
				type: "session_start",
				reason: "resume",
				previousSessionFile: file,
			});
			if (host.session !== prior || !prior.isIdle) return false;
			const change = await host.switchSession(file);
			return !change.cancelled;
		} finally {
			staged?.session.dispose();
			staged = undefined;
		}
	}

	controls.models = {
		refs: () => Array.from(catalog().models.keys()),
		async pick(dialogs, query) {
			const prior = host.session;
			const current = prior.sessionManager;
			const file = current.getSessionFile();
			if (!file || !prior.isIdle) throw new Error("저장된 대화가 대기 중일 때만 변경할 수 있습니다.");
			const ref = await pickModel(dialogs, savedModel(current, catalog()), query);
			if (!ref || host.session !== prior || !prior.isIdle) return;
			const ok = await rebindCurrentSession(ref);
			if (!ok) return;
			const active = host.session.model;
			if (!active || `${active.provider}/${active.id}` !== ref) throw new Error("모델 변경을 확인할 수 없습니다.");
			if (savedModel(current, catalog()) !== ref) current.appendModelChange(active.provider, active.id);
			try {
				saveQuickModel(ref);
			} catch {
				throw new Error("현재 모델은 변경됐지만 기본 모델을 저장하지 못했습니다.");
			}
			return ref;
		},
	};

	controls.sudoPrompt = {
		status: () => describeSudoPrompt(loadSudoPrompt(undefined, activeSudoPromptOverride)),
		async manage(dialogs, query) {
			const prior = host.session;
			const file = prior.sessionManager.getSessionFile();
			if (!file || !prior.isIdle)
				throw new Error("저장된 대화가 대기 중일 때만 시스템 프롬프트를 변경할 수 있습니다.");
			const result = await runSudoPromptDialog(dialogs, undefined, query, activeSudoPromptOverride);
			if (result.changed) {
				// Interactive edits take precedence over any launch-time CLI --sudoprompt override.
				activeSudoPromptOverride = undefined;
				await rebindCurrentSession();
			}
			return { message: result.message, preview: result.preview };
		},
	};

	return {
		controls,
		host,
		dispose: async () => {
			await controls.dispose();
			await host.dispose();
			release?.();
		},
	};
}

export async function interactive(
	manager: SessionManager,
	initial: string,
	model?: string,
	predictor?: string | null,
	yolo = false,
	sudoPromptOverride?: SudoPromptOverride,
	writeRoot?: string,
	noWriteScope = false,
) {
	const { controls, host, dispose } = await createInteractiveHost(
		manager,
		model,
		predictor,
		yolo,
		sudoPromptOverride,
		writeRoot,
		noWriteScope,
	);
	try {
		const ui = new InteractiveMode(
			host,
			{
				initialMessage: initial || undefined,
				tuiStyle: "step",
				sessionRoot: manager.getSessionDir(),
				skipManagedTools: true,
				disableBackgroundServices: true,
				showChangelog: false,
				allowedAuthProviders: [],
			},
			controls,
		);
		await ui.run();
	} finally {
		await dispose();
	}
}
