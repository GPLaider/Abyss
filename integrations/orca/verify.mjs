import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { writeFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (!process.argv[2]) throw new Error("Usage: node integrations/orca/verify.mjs <patched-orca-root>");
const root = resolve(process.argv[2]);
const cli = fileURLToPath(new URL("../../apps/cli/dist/abyss.js", import.meta.url));
assert(existsSync(cli), "Build Abyss first");
assert(
	existsSync(join(root, "src/main/worker-thread-child-process/worker-thread-child-process-entry.js")),
	"Build Orca's child process worker first",
);
const home = realpathSync(mkdtempSync(join(tmpdir(), "abyss-orca-")));
const calls = [];
const requests = [];
const server = createServer(async (req, res) => {
	calls.push(req.url);
	let data = "";
	for await (const part of req) data += part;
	const body = JSON.parse(data);
	requests.push(body);
	res.writeHead(200, { "Content-Type": "text/event-stream" });
	const chunk = {
		id: "r",
		model: "demo",
		choices: [{ index: 0, delta: { role: "assistant", content: "gateway reply" }, finish_reason: "stop" }],
		usage: { prompt_tokens: 30, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 10 } },
	};
	if (body.messages.at(-1)?.content?.[0]?.text === "delegate") {
		chunk.choices = [
			{
				index: 0,
				delta: {
					role: "assistant",
					tool_calls: [
						{
							index: 0,
							id: "child-review",
							type: "function",
							function: { name: "spawn_subagent", arguments: JSON.stringify({ task: "review this" }) },
						},
					],
				},
				finish_reason: "tool_calls",
			},
		];
	}
	res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
});
try {
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const cwd = join(home, "workspace");
	const listing = join(home, "model probe");
	mkdirSync(cwd);
	mkdirSync(listing);
	const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, ORCA_BACKGROUND_LAUNCH: "1" };
	for (const name of ["SystemRoot", "WINDIR", "ComSpec", "PATHEXT"]) {
		if (process.env[name]) env[name] = process.env[name];
	}
	for (const name of Object.keys(process.env)) delete process.env[name];
	Object.assign(process.env, env);
	process.chdir(root);
	const orca = createRequire(join(root, "package.json"));
	orca("tsx/cjs");
	// Bundle the renderer catalog independently of Electron. Use English fallback labels.
	const labels = join(home, "i18n.js");
	writeFileSync(labels, "export const translate = (key, fallback) => fallback");
	const renderer = join(home, "catalog.cjs");
	orca("esbuild").buildSync({
		entryPoints: [join(root, "src/renderer/src/lib/agent-catalog/agent-catalog-entries.ts")],
		bundle: true,
		platform: "node",
		format: "cjs",
		outfile: renderer,
		loader: { ".svg": "dataurl", ".png": "dataurl" },
		alias: { "@/i18n/i18n": labels },
	});
	const entries = orca(renderer)
		.buildAgentCatalogEntries()
		.filter((entry) => entry.id === "abyss");
	assert.equal(entries.length, 1);
	assert.equal(entries[0].cmd, "abyss");
	assert.equal(entries[0].label, "Abyss");
	assert.match(entries[0].iconUrl, /^data:image\/svg/);
	console.log("Renderer catalog includes one Abyss entry with bundled whale.");

	orca("./src/cli/runtime/profile/cli-app-environment.ts").ensureCliAppEnvironment(join(root, "package.json"));
	const { structuredAgentRuntimeRegistration } = orca(
		"./src/main/runtime/agent-session/installation/structured-agent-runtime-registrations.ts",
	);
	const { acpLaunchSpecFor } = orca("./src/main/acp/launch/acp-launch-registry.ts");
	const { resolveAcpLaunchCommandAsync } = orca("./src/main/acp/launch/acp-launch-command.ts");
	const { createAcpAgentConnection } = orca("./src/main/acp/process/acp-agent-connection.ts");
	const { readSessionModels } = orca("./src/main/acp/discovery/acp-listing-session-models.ts");
	const { AcpTimelineTranslator } = orca("./src/main/acp/timeline/acp-timeline-translator.ts");
	const { agentChatPermissionModes } = orca("./src/shared/agent-launch/permissions/agent-chat-permission-support.ts");
	const { isTuiAgent } = orca("./src/shared/agent-launch/catalog/tui-agent-config.ts");
	assert(isTuiAgent("abyss"));
	const spec = acpLaunchSpecFor("abyss");
	const registration = structuredAgentRuntimeRegistration("abyss");
	assert.equal(registration?.definition.handleTransport, "acp");
	assert.deepEqual(agentChatPermissionModes("abyss").modes, ["ask", "full-access"]);
	for (const name of ["opencode", "codex"])
		assert.equal(structuredAgentRuntimeRegistration(name)?.definition.agent, name);
	assert.equal(spec.command, "abyss");
	const commandSettings = { agentCmdOverrides: { abyss: `"${process.execPath}" "${cli}"` } };
	const launch = await resolveAcpLaunchCommandAsync(spec, env, { commandSettings, dataDirectory: home });
	const account = await spec.account.resolve({ launchEnv: env, stateDirectory: home });
	assert.equal(account.path, join(home, ".abyss"));
	mkdirSync(account.path, { recursive: true });
	const profile = {
		id: "local",
		api: "openai-completions",
		enabled: true,
		baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
		models: [{ id: "demo", contextWindow: 8192, maxTokens: 1024 }],
	};
	writeFileSync(
		join(account.path, "providers.json"),
		JSON.stringify({ profiles: [profile, { ...profile, id: "disabled", enabled: false }] }),
	);
	const args = spec.args({ fullAccess: false, pluginDirs: [] });
	assert.deepEqual(args, ["acp"]);
	const diagnostics = [];
	async function connect(argv, options, run) {
		const connection = createAcpAgentConnection(
			{
				command: launch.command,
				args: [...launch.prefixArgs, ...argv],
				cwd,
				env: spec.account.environment(account, env),
			},
			{ onDiagnostic: (msg) => diagnostics.push(msg), ...options },
		);
		try {
			const init = await connection.initialize();
			assert.equal(init.agentInfo.name, "abyss");
			assert.equal(init.protocolVersion, 1);
			return await run(connection);
		} finally {
			assert(await connection.close());
		}
	}

	async function verify() {
		const probe = await spec.modelDiscovery.argsInSessionFolder(listing, args, env);
		const catalog = await connect(probe, {}, (connection) =>
			readSessionModels(spec, spec.modelDiscovery, connection, listing),
		);
		assert.deepEqual(
			catalog.models.map((m) => m.id),
			["faux/faux-1", "local/demo"],
		);
		assert(!existsSync(join(account.path, "sessions")));
		assert(existsSync(join(listing, "sessions")));
		console.log("Orca registered Abyss and discovered both active models in an isolated session.");
		let choice = "allow_once";
		let permissionStarted;
		let withdrawn = false;
		const options = {
			onPermission: async (request, context) => {
				if (choice === "wait") {
					permissionStarted();
					await new Promise((resolve) => context.signal.addEventListener("abort", resolve, { once: true }));
					withdrawn = true;
					return { outcome: { outcome: "cancelled" } };
				}
				const { optionId } = request.options.find((option) => option.kind === choice);
				return { outcome: { outcome: "selected", optionId } };
			},
		};
		const sessionId = await connect(args, options, async (connection) => {
			const opened = await connection.start({ cwd, mcpServers: [] });
			assert.equal(opened.kind, "new");
			await assert.rejects(connection.setConfigOption("model", "unsupported"), { code: -32602 });
			await connection.setConfigOption("model", catalog.models[0].id);
			const timeline = new AcpTimelineTranslator({ sessionId: opened.sessionId, dialect: spec.dialect });
			const events = timeline.openPrompt("one", Date.now()).events;
			const unsubscribe = connection.subscribe((event) => events.push(...timeline.sessionEvent(event, Date.now())));
			try {
				// Verify multiple text deltas.
				const text = "hello from the Orca native chat session";
				const reply = await connection.prompt([{ type: "text", text }]);
				assert.equal(reply.stopReason, "end_turn");
				events.push(...timeline.promptResult("one", reply, Date.now()));
				const deltas = events.filter((event) => event.type === "text.delta");
				assert(deltas.length > 1);
				assert.equal(deltas.map((event) => event.text).join(""), `Fake turn 1: ${text}`);
				assert.deepEqual(
					events.filter((event) => event.type !== "text.delta").map((event) => event.type),
					["turn.open", "input.accepted", "item.open", "item.update", "item.close", "turn.end"],
				);
				console.log("Orca timeline:", [...new Set(events.map((event) => event.type))]);
				return opened.sessionId;
			} finally {
				unsubscribe();
				timeline.dispose();
			}
		});
		await connect(args, options, async (connection) => {
			const updates = [];
			connection.subscribe((event) => updates.push(event.notification.update));
			const loaded = await connection.start({ cwd, sessionId, mcpServers: [] });
			assert.equal(loaded.kind, "load");
			assert.equal(loaded.sessionId, sessionId);
			assert.deepEqual(
				updates.map((u) => u.sessionUpdate),
				["user_message_chunk", "tool_call", "tool_call_update", "agent_message_chunk"],
			);
			updates.length = 0;
			const prompt = (text) => connection.prompt([{ type: "text", text }]);
			assert.equal((await prompt("again")).stopReason, "end_turn");
			assert.equal(
				updates
					.filter((u) => u.sessionUpdate === "agent_message_chunk")
					.map((u) => u.content.text)
					.join(""),
				"Fake turn 2: again",
			);
			choice = "reject_once";
			assert.equal((await prompt("deny")).stopReason, "refusal");
			assert.equal(updates.at(-1).status, "failed");
			choice = "wait";
			const waiting = new Promise((resolve) => {
				permissionStarted = resolve;
			});
			const pending = prompt("cancel");
			await waiting;
			await connection.cancel();
			assert.equal((await pending).stopReason, "cancelled");
			assert(withdrawn);
			choice = "allow_once";
			const streaming = new Promise((resolve) => {
				const off = connection.subscribe((event) => {
					if (event.notification.update.sessionUpdate === "agent_message_chunk") {
						off();
						resolve();
					}
				});
			});
			const interrupted = prompt("stream ".repeat(500));
			await streaming;
			await connection.cancel();
			assert.equal((await interrupted).stopReason, "cancelled");
			assert.equal((await prompt("recover")).stopReason, "end_turn");
			console.log("Restart, replay, resume, refusal, approval withdrawal, stream cancellation and recovery passed.");
		});
		assert.deepEqual(calls, []);
		await connect(args, options, async (connection) => {
			await connection.start({ cwd, sessionId, mcpServers: [] });
			await assert.rejects(connection.setConfigOption("model", "disabled/demo"), { code: -32602 });
			await connection.setConfigOption("model", "local/demo");
		});
		await connect(args, options, async (connection) => {
			const updates = [];
			connection.subscribe((e) => updates.push(e.notification.update));
			await connection.start({ cwd, sessionId, mcpServers: [] });
			updates.length = 0;
			const reply = await connection.prompt([{ type: "text", text: "use gateway" }]);
			assert.equal(reply.stopReason, "end_turn");
			assert.equal(
				updates
					.filter((u) => u.sessionUpdate === "agent_message_chunk")
					.map((u) => u.content.text)
					.join(""),
				"gateway reply",
			);
			const window = updates.find((u) => u.sessionUpdate === "usage_update");
			assert.equal(window.used, 35);
			assert.equal(window.size, 8192);
			assert.equal(reply._meta["abyss/usage"].estimatedUsd, null);
			assert.equal(reply._meta["abyss/usage"].attempts[0].tokens.cacheRead, 10);
			const timeline = new AcpTimelineTranslator({ sessionId, dialect: spec.dialect });
			timeline.openPrompt("review", Date.now());
			const off = connection.subscribe((event) => timeline.sessionEvent(event, Date.now()));
			try {
				const delegated = await connection.prompt([{ type: "text", text: "delegate" }]);
				assert.equal(delegated.stopReason, "end_turn");
				assert.equal(requests[2].messages.at(-1).content, "review this");
				assert(!requests[2].tools?.length);
				assert.equal(requests[3].messages.at(-1).role, "tool");
				assert.deepEqual(
					timeline.subagents.drainEvidence().map((e) => e.type),
					["live", "ended"],
				);
				assert(timeline.subagents.isEnded("child-review"));
				assert(updates.some((u) => u.toolCallId === "child-review" && u.rawOutput === "gateway reply"));
			} finally {
				off();
				timeline.dispose();
			}
			await connection.setConfigOption("mode", "chat");
			const chat = await connection.prompt([{ type: "text", text: "just chat" }]);
			assert.equal(chat.stopReason, "end_turn");
			assert(!requests.at(-1).tools?.length);
			console.log("Orca agent review, child evidence and tool-free chat passed.");
			writeFileSync(
				join(account.path, "providers.json"),
				JSON.stringify({ profiles: [{ ...profile, enabled: false }] }),
			);
			await assert.rejects(connection.prompt([{ type: "text", text: "unavailable" }]), { code: -32602 });
		});
		assert.deepEqual(calls, Array(5).fill("/v1/chat/completions"));
		console.log("Orca model switch, persisted selection, context and cache usage passed.");
		assert.deepEqual(diagnostics, []);
	}
	const timeout = setTimeout(() => {
		throw new Error("Orca verification timed out");
	}, 45000);
	try {
		await verify();
	} finally {
		clearTimeout(timeout);
	}
} finally {
	server.close();
	server.closeAllConnections();
	rmSync(home, { recursive: true, force: true });
}
