import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import { type AgentSession, isToolCommandFailure, type SessionManager, STEPCODE_VERSION } from "@abyss/coding-agent";
import { contentText } from "@abyss/providers";
import { isWriteScopeDisabled, workspaceWriteRoot } from "./abyss-approval.ts";
import { type Catalog, catalog } from "./abyss-catalog.ts";
import { isPersistentEnabled, setPersistentEnabled } from "./abyss-persistent.ts";
import { predictionTarget, predictNext } from "./abyss-prediction.ts";
import {
	createAbyssSession,
	createAbyssTurn,
	SessionNotFoundError,
	savedModel,
	withSavedSession,
} from "./abyss-runtime.ts";
import { finalVerification, testObservation } from "./abyss-verification.ts";

type Id = string | number;
type Params = Record<string, unknown>;
type Mode = "agent" | "persistent" | "chat";
type Attached = { cwd: string; current: string; mode: Mode; predictionLeaf?: string };
type ActiveTurn = {
	controller: AbortController;
	done: Promise<unknown>;
	ready: Promise<boolean>;
	resolveReady: (ready: boolean) => void;
	session?: AgentSession;
};

function deferred<T>() {
	let settle: (value: T) => void = () => {};
	const promise = new Promise<T>((resolve) => {
		settle = resolve;
	});
	return { promise, resolve: (value: T) => settle(value) };
}

// Read-only workspace inspection tools run without prompting over ACP so unattended
// sessions do not stall on permission timeouts. Mutating/exec tools and faux test tools
// continue to pass through session/request_permission.
const acpAutoApprovedTools: ReadonlySet<string> = new Set(["read", "ls", "find", "grep"]);

function modeOf(manager: SessionManager): Mode {
	const entry = manager
		.getBranch()
		.reverse()
		.find((e) => e.type === "custom" && e.customType === "abyss.mode");
	if (!entry) return isPersistentEnabled(manager) ? "persistent" : "agent";
	requireParam(
		entry.type === "custom" && (entry.data === "agent" || entry.data === "persistent" || entry.data === "chat"),
	);
	return entry.data;
}
function reviewText(result: unknown) {
	if (!object(result) || !Array.isArray(result.content)) return;
	const first: unknown = result.content[0];
	return object(first) && typeof first.text === "string" ? first.text : undefined;
}
function toolTitle(name: string) {
	if (name === "spawn_subagent") return "독립 검토";
	if (name === "count_turns") return "대화 횟수 확인";
	return name;
}

function toolOutcome(name: string, result: unknown, isError: boolean) {
	const details = object(result) ? result.details : undefined;
	const rawOutput =
		name === "spawn_subagent" && !isError
			? reviewText(result)
			: name === "bash"
				? testObservation(details)
				: undefined;
	return { rawOutput, status: isError || isToolCommandFailure(details) ? "failed" : "completed" };
}
function configOptions(choices: Catalog, model: string, mode: Mode = "agent") {
	return [
		{ id: "model", category: "model", type: "select", name: "모델", currentValue: model, options: choices.options },
		{
			id: "mode",
			category: "mode",
			type: "select",
			name: "모드",
			currentValue: mode,
			options: [
				{ value: "agent", name: "에이전트" },
				{ value: "persistent", name: "Persistent(지속)" },
				{ value: "chat", name: "채팅(도구 없음)" },
			],
		},
	];
}
class RpcError extends Error {
	readonly code: number;
	constructor(code: number, message: string) {
		super(message);
		this.code = code;
	}
}

// Report actionable categories without exposing transport bodies, private paths or model text.
function sessionFailure(error: unknown): RpcError {
	if (error instanceof RpcError) return error;
	if (error instanceof SessionNotFoundError) return new RpcError(-32602, error.message);
	switch (object(error) ? error.code : undefined) {
		case "ELOCKED":
			return new RpcError(-32603, "session_busy");
		case "EACCES":
		case "EPERM":
			return new RpcError(-32603, "세션 저장 권한이 없습니다.");
		case "ENOSPC":
			return new RpcError(-32603, "세션 저장 공간이 부족합니다.");
		case "ECONNREFUSED":
		case "ENOTFOUND":
			return new RpcError(-32603, "공급자에 연결할 수 없습니다.");
		case "ETIMEDOUT":
			return new RpcError(-32603, "공급자 응답 시간이 초과되었습니다.");
		default:
			return new RpcError(-32603, "세션을 열거나 실행할 수 없습니다.");
	}
}

function object(value: unknown): value is Params {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function requireParam(condition: unknown): asserts condition {
	if (!condition) throw new RpcError(-32602, "Invalid or unsupported parameters");
}

function promptText(blocks: unknown) {
	requireParam(Array.isArray(blocks));
	const text = blocks
		.map((block: unknown) => {
			requireParam(object(block) && block.type === "text" && typeof block.text === "string");
			return block.text;
		})
		.join("");
	requireParam(text.trim());
	return text;
}

function textChunk(role: "user" | "agent", text: string) {
	return {
		sessionUpdate: role === "user" ? "user_message_chunk" : "agent_message_chunk",
		content: { type: "text", text },
	};
}

class AcpHost {
	private readonly choices: Catalog;
	private readonly writeRoot?: string;
	private readonly defaultPersistent: boolean;
	private readonly noWriteScope: boolean;
	constructor(choices: Catalog, writeRoot?: string, defaultPersistent = false, noWriteScope = false) {
		this.choices = choices;
		this.writeRoot = writeRoot;
		this.defaultPersistent = defaultPersistent;
		this.noWriteScope = noWriteScope;
	}
	private initialized = false;
	private readonly sessions = new Map<string, Attached>();
	private readonly loading = new Set<string>();
	private readonly active = new Map<string, ActiveTurn>();
	private readonly predictions = new Map<string, { controller: AbortController; done: Promise<string> }>();
	private readonly permissions = new Map<Id, (allowed: boolean) => void>();
	private sequence = 0;
	private closed = false;

	close() {
		this.closed = true;
		for (const job of this.predictions.values()) job.controller.abort();
		for (const turn of this.active.values()) turn.controller.abort();
	}

	private async send(frame: Params) {
		if (this.closed) return;
		await new Promise<void>((resolve, reject) => {
			process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`, (error) =>
				error ? reject(error) : resolve(),
			);
		});
	}

	private update(sessionId: string, update: Params) {
		return this.send({ method: "session/update", params: { sessionId, update } });
	}

	private async permission(
		sessionId: string,
		toolCallId: string,
		title: string,
		signal: AbortSignal,
		rawInput?: unknown,
	) {
		if (signal.aborted) return false;
		const id = `permission-${++this.sequence}`;
		let settle!: (approved: boolean) => void;
		const result = new Promise<boolean>((resolve) => {
			settle = resolve;
		});
		this.permissions.set(id, settle);
		let withdrawn = false;
		const deny = () => {
			withdrawn = true;
			settle(false);
		};
		signal.addEventListener("abort", deny, { once: true });
		const timeout = setTimeout(deny, 60000);
		try {
			await this.send({
				id,
				method: "session/request_permission",
				params: {
					sessionId,
					toolCall: { toolCallId, title, rawInput, kind: "other", status: "pending" },
					options: [
						{ optionId: "allow", kind: "allow_once", name: "한 번 허용" },
						{ optionId: "deny", kind: "reject_once", name: "거절" },
					],
				},
			});
			const allowed = await result;
			if (withdrawn) await this.send({ method: "$/cancel_request", params: { requestId: id } });
			return allowed;
		} finally {
			clearTimeout(timeout);
			signal.removeEventListener("abort", deny);
			this.permissions.delete(id);
		}
	}

	private async prompt(manager: SessionManager, text: string, signal: AbortSignal, turn: ActiveTurn) {
		const sessionId = manager.getSessionId();
		// Pin the catalog for this connection, but honor revocation before each dispatch.
		const model = savedModel(manager, this.choices);
		if (!this.choices.options.some((o) => o.value === model)) throw new RpcError(-32602, "활성 모델을 선택하세요.");
		const selected = this.choices.models.get(model);
		if (selected && !isDeepStrictEqual(selected, catalog(this.choices.home).models.get(model)))
			throw new RpcError(-32602, "공급자 설정이 변경되었습니다. 다시 연결하세요.");
		const mode = modeOf(manager);
		if (mode === "persistent" && !isPersistentEnabled(manager)) setPersistentEnabled(manager, true);
		const { session, finish } = await createAbyssTurn(
			manager,
			text,
			this.choices,
			undefined,
			500,
			mode === "chat" ? "chat" : "agent",
			undefined,
			undefined,
			undefined,
			this.writeRoot,
			this.noWriteScope,
		);
		turn.session = session;
		let stopping: Promise<void> | undefined;
		let stopReason = "cancelled";
		let denied = false;
		const before = session.agent.beforeToolCall;
		session.agent.beforeToolCall = async (context, toolSignal) => {
			const decision = await before?.(context, toolSignal);
			if (decision?.block) return decision;
			const toolCallId = context.toolCall.id;
			if (
				!acpAutoApprovedTools.has(context.toolCall.name) &&
				(!(await this.permission(sessionId, toolCallId, toolTitle(context.toolCall.name), signal, context.args)) ||
					signal.aborted)
			) {
				denied = true;
				return { block: true, terminate: true, reason: "승인이 거절되었습니다." };
			}
			await this.update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "in_progress" });
			return decision;
		};
		const unsubscribe = session.agent.subscribe(async (event) => {
			if (event.type === "agent_start") {
				turn.resolveReady(true);
				if (signal.aborted) stopping = session.abort();
			} else if (event.type === "tool_execution_start") {
				await this.update(sessionId, {
					sessionUpdate: "tool_call",
					toolCallId: event.toolCallId,
					title: toolTitle(event.toolName),
					rawInput: event.args,
					kind: "other",
					status: "pending",
				});
			} else if (event.type === "tool_execution_end") {
				await this.update(sessionId, {
					sessionUpdate: "tool_call_update",
					toolCallId: event.toolCallId,
					...toolOutcome(event.toolName, event.result, event.isError),
				});
			} else if (
				event.type === "message_update" &&
				event.assistantMessageEvent.type === "text_delta" &&
				!signal.aborted
			) {
				await this.update(sessionId, textChunk("agent", event.assistantMessageEvent.delta));
			}
		});
		const cancel = () => {
			stopping = session.abort();
		};
		let usage: ReturnType<typeof finish>;
		signal.addEventListener("abort", cancel, { once: true });
		try {
			if (!signal.aborted) {
				try {
					await session.prompt(text, { expandPromptTemplates: false });
				} catch (error) {
					if (!signal.aborted) throw error;
				}
			}
			if (!signal.aborted) {
				const last = session.messages.at(-1);
				if (denied) stopReason = "refusal";
				else if (last?.role === "assistant" && last.stopReason === "stop") {
					stopReason = "end_turn";
					const note = finalVerification(session.messages);
					if (note) await this.update(sessionId, textChunk("agent", `\n\n${note}`));
				} else if (last?.role === "assistant" && last.stopReason === "length") stopReason = "max_tokens";
				else if (last?.role === "assistant" && last.stopReason === "error") {
					// Never forward an arbitrary provider response to a connected host.
					const status = /^(?:HTTP\s+)?(401|403|429|5[0-9]{2})\b/u.exec(last.errorMessage ?? "")?.[1];
					throw new RpcError(-32603, status ? `모델 호출 실패 · HTTP ${status}` : "모델 호출에 실패했습니다.");
				} else throw new RpcError(-32603, "답변을 마치기 전에 작업이 종료되었습니다.");
			}
		} finally {
			signal.removeEventListener("abort", cancel);
			unsubscribe();
			await stopping;
			session.dispose();
			usage = finish();
		}
		const last = usage.attempts.at(-1);
		const size = this.choices.models.get(model)?.model.contextWindow;
		if (!signal.aborted && size && last?.status === "normalized" && last.tokens) {
			// Context occupancy is the latest request, never the sum of tool rounds.
			await this.update(sessionId, { sessionUpdate: "usage_update", used: last.tokens.totalTokens, size });
		}
		return { stopReason, _meta: { "abyss/usage": usage } };
	}

	private async steer(sessionId: string, text: string) {
		const turn = this.active.get(sessionId);
		if (!turn || turn.controller.signal.aborted) return { outcome: "promptRequired", queue: "steering" };
		const ready = await turn.ready;
		const session = turn.session;
		if (
			!ready ||
			turn.controller.signal.aborted ||
			this.active.get(sessionId) !== turn ||
			!session ||
			!session.isStreaming
		)
			return { outcome: "promptRequired", queue: "steering" };
		try {
			await session.prompt(text, { expandPromptTemplates: false, streamingBehavior: "steer" });
		} catch (error) {
			if (turn.controller.signal.aborted) return { outcome: "promptRequired", queue: "steering" };
			throw error;
		}
		return { outcome: "injected", queue: "steering" };
	}

	private async replay(manager: SessionManager) {
		const id = manager.getSessionId();
		const turn: AgentSession["messages"] = [];
		for (const entry of manager.getBranch()) {
			if (this.closed) return;
			if (entry.type !== "message") continue;
			const message = entry.message;
			if (message.role === "user") turn.length = 0;
			turn.push(message);
			if (message.role === "user") {
				await this.update(id, textChunk("user", contentText(message.content)));
			} else if (message.role === "assistant") {
				for (const part of message.content) {
					if (part.type === "text") await this.update(id, textChunk("agent", part.text));
					if (part.type === "toolCall")
						await this.update(id, {
							sessionUpdate: "tool_call",
							toolCallId: part.id,
							title: toolTitle(part.name),
							rawInput: part.arguments,
							status: "pending",
							kind: "other",
						});
				}
				const note = finalVerification(turn);
				if (note) await this.update(id, textChunk("agent", `\n\n${note}`));
			} else if (message.role === "toolResult") {
				await this.update(id, {
					sessionUpdate: "tool_call_update",
					toolCallId: message.toolCallId,
					...toolOutcome(message.toolName, message, message.isError),
				});
			}
		}
	}

	// Only a successful, live prompt can be sampled, once. Never sample a
	// loaded transcript, an offline session or a branch changed by another host.
	private async predict(id: string, attached: Attached) {
		const leaf = attached.predictionLeaf;
		const target = predictionTarget(attached.current, this.choices);
		delete attached.predictionLeaf;
		if (!leaf || !target || this.active.has(id) || this.loading.has(id) || this.predictions.has(id)) return null;
		const controller = new AbortController();
		const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4500)]);
		const done = withSavedSession(attached.cwd, id, async (manager) => {
			if (signal.aborted || manager.getLeafId() !== leaf || savedModel(manager, this.choices) !== attached.current)
				return "";
			const fresh = catalog(this.choices.home);
			const pinned = this.choices;
			if (!isDeepStrictEqual(pinned.models.get(attached.current), fresh.models.get(attached.current))) return "";
			if (!isDeepStrictEqual(pinned.models.get(target), fresh.models.get(target))) return "";
			return predictNext(manager, pinned, signal, target);
		});
		this.predictions.set(id, { controller, done });
		try {
			const text = await done;
			return text && !signal.aborted ? { id: leaf, text } : null;
		} catch (error) {
			if (signal.aborted) return null;
			throw error;
		} finally {
			this.predictions.delete(id);
		}
	}

	private async request(method: string, params: Params) {
		if (method === "initialize") {
			requireParam(
				typeof params.protocolVersion === "number" &&
					params.protocolVersion >= 1 &&
					Number.isSafeInteger(params.protocolVersion),
			);
			// The client advertises its highest version. Reply with the highest
			// common version and let the client decide whether to continue.
			const version = Math.min(params.protocolVersion, 1);
			this.initialized = true;
			return {
				protocolVersion: version,
				agentInfo: { name: "abyss", version: STEPCODE_VERSION.value },
				agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } },
				authMethods: [],
				_meta: { steering: { supported: true } },
			};
		}
		if (!this.initialized) throw new RpcError(-32600, "Initialize first");
		if (method === "session/new" || method === "session/load") {
			requireParam(
				typeof params.cwd === "string" &&
					isAbsolute(params.cwd) &&
					Array.isArray(params.mcpServers) &&
					params.mcpServers.length === 0,
			);
			requireParam(
				params.additionalDirectories === undefined ||
					(Array.isArray(params.additionalDirectories) && !params.additionalDirectories.length),
			);
			requireParam(statSync(params.cwd, { throwIfNoEntry: false })?.isDirectory());
			const cwd = realpathSync(params.cwd);
			const writeRoot = object(params._meta) ? params._meta["abyss/writeRoot"] : undefined;
			requireParam(writeRoot === undefined || typeof writeRoot === "string");
			const metaPersistent = object(params._meta) ? params._meta["abyss/persistent"] : undefined;
			requireParam(metaPersistent === undefined || typeof metaPersistent === "boolean");
			const bindRoot = (manager: SessionManager) => {
				if (isWriteScopeDisabled(this.noWriteScope)) return;
				try {
					workspaceWriteRoot(manager, this.writeRoot, writeRoot);
				} catch {
					throw new RpcError(-32602, "쓰기 폴더가 없거나 세션의 작업 범위와 일치하지 않습니다.");
				}
			};
			if (method === "session/new") {
				const manager = createAbyssSession(cwd);
				bindRoot(manager);
				const current = this.choices.defaultModel;
				requireParam(this.choices.options.some((o) => o.value === current));
				const slash = current.indexOf("/");
				manager.appendModelChange(current.slice(0, slash), current.slice(slash + 1));
				manager.persistNewSessionHeader();
				const initialMode: Mode = (metaPersistent ?? this.defaultPersistent) ? "persistent" : "agent";
				if (initialMode === "persistent") {
					manager.appendCustomEntry("abyss.mode", "persistent");
					setPersistentEnabled(manager, true);
				}
				const sessionId = manager.getSessionId();
				this.sessions.set(sessionId, { cwd, current, mode: initialMode });
				return { sessionId, configOptions: configOptions(this.choices, current, initialMode) };
			}
			const id = params.sessionId;
			requireParam(typeof id === "string" && id);
			if (this.active.has(id) || this.loading.has(id)) throw new RpcError(-32603, "session_busy");
			this.loading.add(id);
			try {
				const pending = this.predictions.get(id);
				pending?.controller.abort();
				if (pending) await Promise.allSettled([pending.done]);
				const { current, mode } = await withSavedSession(cwd, id, async (manager) => {
					bindRoot(manager);
					await this.replay(manager);
					return { current: savedModel(manager, this.choices), mode: modeOf(manager) };
				});
				this.sessions.set(id, { cwd, current, mode });
				return { configOptions: configOptions(this.choices, current, mode) };
			} finally {
				this.loading.delete(id);
			}
		}
		if (
			method !== "_abyss/predict" &&
			method !== "_session/steering" &&
			method !== "session/prompt" &&
			method !== "session/set_config_option" &&
			method !== "session/close"
		)
			throw new RpcError(-32601, "Method not found");
		const id = params.sessionId;
		requireParam(typeof id === "string");
		const attached = this.sessions.get(id);
		if (!attached) throw new RpcError(-32602, "연결된 세션이 없습니다.");
		const { cwd } = attached;
		if (method === "_abyss/predict") return this.predict(id, attached);
		if (method === "_session/steering") return this.steer(id, promptText(params.prompt));
		delete attached.predictionLeaf;
		const pending = this.predictions.get(id);
		pending?.controller.abort();
		if (method === "session/close") {
			if (this.loading.has(id)) throw new RpcError(-32603, "session_busy");
			this.sessions.delete(id);
			const active = this.active.get(id);
			active?.controller.abort();
			if (pending) await Promise.allSettled([pending.done]);
			await active?.done;
			return {};
		}
		if (this.active.has(id) || this.loading.has(id)) throw new RpcError(-32603, "session_busy");
		if (method === "session/set_config_option") {
			if (pending) {
				this.loading.add(id);
				try {
					await Promise.allSettled([pending.done]);
				} finally {
					this.loading.delete(id);
				}
			}
			const current = params.value;
			if (params.configId === "mode") {
				requireParam(current === "agent" || current === "persistent" || current === "chat");
				this.loading.add(id);
				try {
					await withSavedSession(cwd, id, async (manager) => {
						if (modeOf(manager) !== current) manager.appendCustomEntry("abyss.mode", current);
						setPersistentEnabled(manager, current === "persistent");
					});
					attached.mode = current;
					return { configOptions: configOptions(this.choices, attached.current, current) };
				} finally {
					this.loading.delete(id);
				}
			}
			requireParam(
				params.configId === "model" &&
					typeof current === "string" &&
					this.choices.options.some((o) => o.value === current),
			);
			if (attached.current === current)
				return { configOptions: configOptions(this.choices, current, attached.mode) };
			this.loading.add(id);
			try {
				await withSavedSession(cwd, id, async (manager) => {
					if (savedModel(manager, this.choices) !== current) {
						const slash = current.indexOf("/");
						manager.appendModelChange(current.slice(0, slash), current.slice(slash + 1));
					}
				});
				attached.current = current;
				return { configOptions: configOptions(this.choices, current, attached.mode) };
			} finally {
				this.loading.delete(id);
			}
		}
		const text = promptText(params.prompt);
		// Reserve before any asynchronous setup, including opening the session file.
		const controller = new AbortController();
		const gate = deferred<boolean>();
		controller.signal.addEventListener("abort", () => gate.resolve(false), { once: true });
		const turn: ActiveTurn = {
			controller,
			done: Promise.resolve(),
			ready: gate.promise,
			resolveReady: gate.resolve,
		};
		const run = () =>
			withSavedSession(cwd, id, async (manager) => {
				if (modeOf(manager) !== attached.mode)
					throw new RpcError(-32603, "모드가 변경되었습니다. 세션을 다시 여세요.");
				if (savedModel(manager, this.choices) !== attached.current)
					throw new RpcError(-32603, "모델이 변경되었습니다. 세션을 다시 여세요.");
				const result = await this.prompt(manager, text, controller.signal, turn);
				const leaf = manager.getLeafId();
				if (result.stopReason === "end_turn" && leaf && !controller.signal.aborted) attached.predictionLeaf = leaf;
				return result;
			});
		const done = (pending ? Promise.allSettled([pending.done]).then(run) : run()).finally(() => gate.resolve(false));
		// `session/close` waits on `done` without handling a rejection.
		turn.done = done.catch(() => undefined);
		this.active.set(id, turn);
		try {
			const response = await done;
			return controller.signal.aborted ? { ...response, stopReason: "cancelled" } : response;
		} catch (error) {
			if (controller.signal.aborted) return { stopReason: "cancelled" };
			throw error;
		} finally {
			gate.resolve(false);
			this.active.delete(id);
		}
	}

	async receive(line: string) {
		let frame: unknown;
		try {
			frame = JSON.parse(line);
		} catch {
			return this.send({ id: null, error: { code: -32700, message: "Parse error" } });
		}
		if (
			!object(frame) ||
			frame.jsonrpc !== "2.0" ||
			(frame.id !== undefined && typeof frame.id !== "string" && typeof frame.id !== "number")
		) {
			return this.send({ id: null, error: { code: -32600, message: "Invalid request" } });
		}
		const { id, method, params } = frame;
		if (method === undefined && id !== undefined && ("result" in frame || "error" in frame)) {
			const outcome = object(frame.result) ? frame.result.outcome : null;
			this.permissions.get(id)?.(
				!("error" in frame) && object(outcome) && outcome.outcome === "selected" && outcome.optionId === "allow",
			);
			return;
		}
		if (id === undefined && typeof method === "string") {
			if (method === "session/cancel" && object(params) && typeof params.sessionId === "string") {
				const session = this.sessions.get(params.sessionId);
				if (session) delete session.predictionLeaf;
				this.predictions.get(params.sessionId)?.controller.abort();
				this.active.get(params.sessionId)?.controller.abort();
			}
			return;
		}
		if (typeof method !== "string" || id === undefined)
			return this.send({ id: null, error: { code: -32600, message: "Invalid request" } });
		try {
			requireParam(object(params));
			const result = await this.request(method, params);
			await this.send({ id, result });
		} catch (error) {
			const failure = sessionFailure(error);
			await this.send({ id, error: { code: failure.code, message: failure.message } });
		}
	}
}

export async function runAcp(choices: Catalog, writeRoot?: string, defaultPersistent = false, noWriteScope = false) {
	const host = new AcpHost(choices, writeRoot, defaultPersistent, noWriteScope);
	const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
	const pending = new Set<Promise<void>>();
	const close = () => {
		host.close();
		input.close();
	};
	process.stdout.on("error", close);
	try {
		for await (const line of input) {
			// A prompt may wait on a client response, so the reader must stay live.
			const work = host
				.receive(line)
				.catch(close)
				.finally(() => pending.delete(work));
			pending.add(work);
		}
	} finally {
		host.close();
		await Promise.all(pending);
		process.stdout.off("error", close);
	}
}
