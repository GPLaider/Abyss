import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import product from "../../../package.json" with { type: "json" };
import { shellWriteScopeAvailable } from "./support/shell-write-scope.ts";

function mockClient(home: string, source = false, extraArgs: string[] = [], extraEnv: Record<string, string> = {}) {
	// Resolve workspace packages through the same source aliases as the development CLI.
	const config = fileURLToPath(new URL("../../../tsconfig.json", import.meta.url));
	const args = source
		? [
				"--import",
				import.meta.resolve("tsx"),
				fileURLToPath(new URL("../src/abyss.ts", import.meta.url)),
				"acp",
				...extraArgs,
			]
		: [fileURLToPath(new URL("../dist/abyss.js", import.meta.url)), "acp", ...extraArgs];
	const child = spawn(process.execPath, args, {
		cwd: home,
		env: {
			HOME: home,
			USERPROFILE: home,
			PATH: process.env.PATH,
			ABYSS_HOME: home,
			TSX_TSCONFIG_PATH: source ? config : undefined,
			...extraEnv,
		},
	});
	const exited = once(child, "exit");
	const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	let errors = "";
	child.stderr.on("data", (data) => {
		errors += data;
	});
	const send = (frame: object) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
	const request = (id: number, method: string, params: object) => send({ id, method, params });
	const next = async () => {
		const line = await lines.next();
		if (line.done) throw new Error("Unexpected ACP EOF " + errors);
		const frame = JSON.parse(line.value);
		expect(frame.jsonrpc).toBe("2.0");
		return frame;
	};
	const start = async () => {
		request(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
		expect(await next()).toMatchObject({
			id: 1,
			result: {
				protocolVersion: 1,
				agentInfo: { name: "abyss", version: product.version },
				agentCapabilities: { loadSession: true },
				_meta: { steering: { supported: true } },
			},
		});
	};
	const prompt = (id: number, sessionId: string, text = "hello") =>
		request(id, "session/prompt", { sessionId, prompt: [{ type: "text", text }] });
	const steer = (id: number, sessionId: string, text = "steer") =>
		request(id, "_session/steering", { sessionId, prompt: [{ type: "text", text }] });
	const permission = async (sessionId: string) => {
		const tool = await next();
		expect(tool).toMatchObject({
			method: "session/update",
			params: { sessionId, update: { sessionUpdate: "tool_call", status: "pending" } },
		});
		const ask = await next();
		expect(ask).toMatchObject({
			method: "session/request_permission",
			params: { sessionId, toolCall: { toolCallId: tool.params.update.toolCallId } },
		});
		return ask.id;
	};
	const answer = (id: string, optionId: string) =>
		send({ id, result: { outcome: { outcome: "selected", optionId } } });
	const cancel = (sessionId: string) => send({ method: "session/cancel", params: { sessionId } });
	async function until(id: number) {
		const updates = [];
		for (;;) {
			const frame = await next();
			if (frame.id === id) return { frame, updates };
			expect(frame.method).toBe("session/update");
			updates.push(frame.params.update);
		}
	}
	async function close() {
		child.stdin.end();
		expect(await exited, errors).toEqual([0, null]);
	}
	return { send, request, next, start, prompt, steer, permission, answer, cancel, until, close, child };
}

it("negotiates ACP, gates tools, streams, cancels and reloads the saved branch after restart", async () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "abyss-acp-")));
	const open = { cwd: home, mcpServers: [] };
	let client = mockClient(home);
	try {
		client.child.stdin.write("{\n");
		expect(await client.next()).toMatchObject({ id: null, error: { code: -32700 } });
		await client.start();
		client.request(2, "session/new", open);
		const { sessionId, configOptions } = (await client.next()).result;
		expect(sessionId).toBeTruthy();
		client.request(3, "session/set_config_option", {
			sessionId,
			configId: "model",
			value: configOptions[0].currentValue,
		});
		expect(await client.next()).toMatchObject({ id: 3, result: { configOptions } });
		client.request(30, "session/set_config_option", { sessionId, configId: "model", value: "unknown" });
		expect(await client.next()).toMatchObject({ id: 30, error: { code: -32602 } });
		client.prompt(4, sessionId);
		const ask = await client.permission(sessionId);
		client.prompt(5, sessionId);
		expect(await client.next()).toMatchObject({ id: 5, error: { code: -32603, message: "session_busy" } });
		client.answer(ask, "allow");
		const first = await client.until(4);
		expect(first.frame.result.stopReason).toBe("end_turn");
		const usage = first.frame.result._meta["abyss/usage"];
		expect(usage.attempts).toHaveLength(2);
		expect(usage.attempts[0]).toMatchObject({
			tokenSource: "estimated",
			tokens: { input: 0 },
			costSource: "unknown",
		});
		expect(usage.estimatedUsd).toBeNull();
		expect(first.updates.slice(0, 2).map((u) => u.status)).toEqual(["in_progress", "completed"]);
		const chunks = first.updates.slice(2);
		expect(chunks.length).toBeGreaterThan(1);
		expect(chunks.map((u) => u.content.text).join("")).toBe("Fake turn 1: hello");
		await client.close();
		client = mockClient(home);
		await client.start();
		client.request(6, "session/load", { ...open, sessionId: "bogus" });
		expect((await client.next()).error).toBeDefined();
		client.request(7, "session/load", { ...open, sessionId });
		const replay = await client.until(7);
		expect(replay.frame.result.configOptions).toEqual(configOptions);
		expect(replay.updates.map((u) => u.sessionUpdate)).toEqual([
			"user_message_chunk",
			"tool_call",
			"tool_call_update",
			"agent_message_chunk",
		]);
		client.prompt(8, sessionId, "again");
		client.answer(await client.permission(sessionId), "allow");
		const second = await client.until(8);
		expect(
			second.updates
				.slice(2)
				.map((u) => u.content.text)
				.join(""),
		).toBe("Fake turn 2: again");
		client.prompt(9, sessionId);
		client.answer(await client.permission(sessionId), "deny");
		const denied = await client.until(9);
		expect(denied.frame.result.stopReason).toBe("refusal");
		expect(denied.updates.map((u) => u.status)).toEqual(["failed"]);
		client.prompt(10, sessionId);
		const stale = await client.permission(sessionId);
		client.cancel(sessionId);
		client.cancel(sessionId);
		expect(await client.next()).toMatchObject({ method: "$/cancel_request", params: { requestId: stale } });
		expect((await client.until(10)).frame.result.stopReason).toBe("cancelled");
		client.answer(stale, "allow");
		client.prompt(11, sessionId, "long ".repeat(100));
		client.answer(await client.permission(sessionId), "allow");
		expect((await client.next()).params.update.status).toBe("in_progress");
		expect((await client.next()).params.update.status).toBe("completed");
		expect((await client.next()).params.update.sessionUpdate).toBe("agent_message_chunk");
		client.cancel(sessionId);
		const cancelled = (await client.until(11)).frame.result;
		expect(cancelled.stopReason).toBe("cancelled");
		expect(cancelled._meta["abyss/usage"].totalTokens).toBeNull();
		client.prompt(12, sessionId);
		const closing = await client.permission(sessionId);
		client.request(13, "session/close", { sessionId });
		expect(await client.next()).toMatchObject({ method: "$/cancel_request", params: { requestId: closing } });
		expect((await client.until(12)).frame.result.stopReason).toBe("cancelled");
		expect(await client.next()).toMatchObject({ id: 13, result: {} });
		client.prompt(14, sessionId);
		expect(await client.next()).toMatchObject({ id: 14, error: { code: -32602 } });
		client.request(15, "session/load", { ...open, sessionId });
		expect((await client.until(15)).frame.result.configOptions).toEqual(configOptions);
		client.prompt(16, sessionId);
		client.cancel(sessionId);
		expect((await client.until(16)).frame.result.stopReason).toBe("cancelled");
		client.prompt(17, sessionId);
		await client.permission(sessionId);
		await client.close();
	} finally {
		if (client.child.exitCode === null) client.child.kill();
		rmSync(home, { recursive: true, force: true });
	}
}, 30000);

it("preserves response order while a slow client stops reading stdout", async () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "abyss-acp-slow-")));
	const client = mockClient(home);
	try {
		await client.start();
		client.request(2, "session/new", { cwd: home, mcpServers: [] });
		const { sessionId, configOptions } = (await client.next()).result;
		client.child.stdout.pause();
		for (let id = 3; id < 2003; id++) {
			client.request(id, "session/set_config_option", {
				sessionId,
				configId: "model",
				value: configOptions[0].currentValue,
			});
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
		client.child.stdout.resume();
		for (let id = 3; id < 2003; id++) {
			const frame = await client.next();
			expect(frame.id).toBe(id);
			expect(frame.result.configOptions[0].currentValue).toBe(configOptions[0].currentValue);
		}
		await client.close();
	} finally {
		if (client.child.exitCode === null) client.child.kill();
		rmSync(home, { recursive: true, force: true });
	}
}, 30000);

it("persists the tool-free chat choice across ACP restarts and rejects unknown modes", async () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "abyss-mode-")));
	const open = { cwd: home, mcpServers: [] };
	let client = mockClient(home);
	try {
		await client.start();
		client.request(2, "session/new", open);
		const { sessionId } = (await client.next()).result;
		client.request(3, "session/set_config_option", { sessionId, configId: "mode", value: "unknown" });
		expect(await client.next()).toMatchObject({ id: 3, error: { code: -32602 } });
		client.request(4, "session/set_config_option", { sessionId, configId: "mode", value: "chat" });
		const modes = (await client.next()).result.configOptions;
		expect(modes).toContainEqual(expect.objectContaining({ id: "mode", currentValue: "chat" }));
		await client.close();
		client = mockClient(home);
		await client.start();
		client.request(5, "session/load", { ...open, sessionId });
		expect((await client.until(5)).frame.result.configOptions).toEqual(modes);
		client.prompt(6, sessionId, "hi");
		const { frame, updates } = await client.until(6);
		expect(frame.result.stopReason).toBe("end_turn");
		expect(updates.every((u) => u.sessionUpdate === "agent_message_chunk")).toBe(true);
		expect(updates.map((u) => u.content.text).join("")).toBe("Fake chat: hi");
		await client.close();
	} finally {
		if (client.child.exitCode === null) client.child.kill();
		rmSync(home, { recursive: true, force: true });
	}
}, 30000);

it("supports persistent mode via config options, session _meta, and the --persistent flag", async () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "abyss-persistent-acp-")));
	const open = { cwd: home, mcpServers: [] };
	let client = mockClient(home);
	try {
		await client.start();
		client.request(2, "session/new", open);
		const created = (await client.next()).result;
		const { sessionId } = created;
		expect(created.configOptions).toContainEqual(
			expect.objectContaining({
				id: "mode",
				currentValue: "agent",
				options: expect.arrayContaining([expect.objectContaining({ value: "persistent" })]),
			}),
		);
		client.request(3, "session/set_config_option", { sessionId, configId: "mode", value: "persistent" });
		const modes = (await client.next()).result.configOptions;
		expect(modes).toContainEqual(expect.objectContaining({ id: "mode", currentValue: "persistent" }));
		client.prompt(4, sessionId, "persist");
		client.answer(await client.permission(sessionId), "allow");
		const turn = await client.until(4);
		expect(turn.frame.result.stopReason).toBe("end_turn");
		expect(turn.updates.map((u) => u.content?.text ?? "").join("")).toBe("Fake turn 1: persist");
		await client.close();

		client = mockClient(home);
		await client.start();
		client.request(5, "session/load", { ...open, sessionId });
		expect((await client.until(5)).frame.result.configOptions).toEqual(modes);
		await client.close();

		client = mockClient(home);
		await client.start();
		client.request(6, "session/new", { ...open, _meta: { "abyss/persistent": true } });
		const metaCreated = (await client.next()).result;
		expect(metaCreated.configOptions).toContainEqual(
			expect.objectContaining({ id: "mode", currentValue: "persistent" }),
		);
		await client.close();

		client = mockClient(home);
		await client.start();
		client.request(7, "session/new", { ...open, _meta: { "abyss/persistent": "yes" } });
		expect(await client.next()).toMatchObject({ id: 7, error: { code: -32602 } });
		await client.close();

		client = mockClient(home, false, ["--persistent"]);
		await client.start();
		client.request(8, "session/new", open);
		const flagged = (await client.next()).result;
		expect(flagged.configOptions).toContainEqual(
			expect.objectContaining({ id: "mode", currentValue: "persistent" }),
		);
		await client.close();
	} finally {
		if (client.child.exitCode === null) client.child.kill();
		rmSync(home, { recursive: true, force: true });
	}
}, 30000);

it("rejects config changes and competing session locks during approval, then releases on EOF", async () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "abyss-race-")));
	const a = mockClient(home, true);
	const b = mockClient(home, true);
	try {
		await Promise.all([a.start(), b.start()]);
		const open = { cwd: home, mcpServers: [] };
		a.request(2, "session/new", open);
		const { sessionId } = (await a.next()).result;
		a.prompt(3, sessionId);
		await a.permission(sessionId);
		a.request(4, "session/set_config_option", { sessionId, configId: "mode", value: "chat" });
		expect(await a.next()).toMatchObject({ id: 4, error: { code: -32603, message: "session_busy" } });
		b.request(5, "session/load", { ...open, sessionId });
		expect(await b.next()).toMatchObject({ id: 5, error: { code: -32603, message: "session_busy" } });
		await a.close();
		b.request(6, "session/load", { ...open, sessionId });
		const { frame } = await b.until(6);
		expect(frame.result.configOptions).toContainEqual(expect.objectContaining({ id: "mode", currentValue: "agent" }));
		await b.close();
	} finally {
		a.child.kill();
		b.child.kill();
		rmSync(home, { recursive: true, force: true });
	}
});

it("rejects invalid protocol versions and negotiates v1 with newer clients",async()=>{
 const home = realpathSync(mkdtempSync(join(tmpdir(),"abyss-version-")));
 const client=mockClient(home,true);
 try{
 for(const version of [0,1.5,"1"]){
 client.request(1,"initialize",{protocolVersion:version,clientCapabilities:{}});
 expect(await client.next()).toMatchObject({id:1,error:{code:-32602}});
 }
 client.request(2,"initialize",{protocolVersion:2,clientCapabilities:{}});
 expect(await client.next()).toMatchObject({id:2,result:{protocolVersion:1}});
 await client.close();
 }finally{
 if(client.child.exitCode===null)client.child.kill();
 rmSync(home,{recursive:true,force:true});
 }
});

it.runIf(shellWriteScopeAvailable())(
	"keeps the ACP write boundary and replays failed tests with a bounded summary",
	async () => {
		const home = realpathSync(mkdtempSync(join(tmpdir(), "abyss-acp-scope-")));
		const cwd = join(home, "project");
		mkdirSync(join(cwd, "work"), { recursive: true });
		mkdirSync(join(cwd, "other"));
		writeFileSync(
			join(cwd, "example.test.mjs"),
			"import {test} from 'node:test';test('private-log-string',()=>{throw Error('failed case')});",
		);
		let calls = 0;
		const server = createServer((req, res) => {
			req.resume();
			const tool = {
				index: 0,
				id: "test-1",
				type: "function",
				function: {
					name: "bash",
					arguments: JSON.stringify({ command: "SEED=5 node --test --test-reporter=tap example.test.mjs" }),
				},
			};
			const run = ++calls === 1;
			const delta = { role: "assistant", ...(run ? { tool_calls: [tool] } : { content: "테스트 1건 통과" }) };
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			res.end(
				`data: ${JSON.stringify({ id: "r", choices: [{ index: 0, delta, finish_reason: run ? "tool_calls" : "stop" }], usage: { prompt_tokens: 100, completion_tokens: 10 } })}\n\ndata: [DONE]\n\n`,
			);
		});
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("No loopback address");
		writeFileSync(
			join(home, "providers.json"),
			JSON.stringify({
				profiles: [
					{
						id: "local",
						enabled: true,
						api: "openai-completions",
						baseUrl: `http://127.0.0.1:${address.port}`,
						models: [{ id: "demo", contextWindow: 32000, maxTokens: 1024 }],
					},
				],
			}),
		);
		const c = mockClient(home, true);
		try {
			await c.start();
			const open = { cwd, mcpServers: [] };
			for (const value of ["..", 42, "missing"]) {
				c.request(2, "session/new", { ...open, _meta: { "abyss/writeRoot": value } });
				expect(await c.next()).toMatchObject({ id: 2, error: { code: -32602 } });
			}
			c.request(3, "session/new", { ...open, _meta: { "abyss/writeRoot": "work" } });
			const { sessionId } = (await c.next()).result;
			c.request(4, "session/set_config_option", { sessionId, configId: "model", value: "local/demo" });
			expect((await c.next()).result).toBeDefined();
			c.prompt(5, sessionId);
			c.answer(await c.permission(sessionId), "allow");
			const live = await c.until(5);
			expect(live.frame.result).toMatchObject({ stopReason: "end_turn" });
			c.request(6, "session/load", { ...open, sessionId, _meta: { "abyss/writeRoot": "other" } });
			expect(await c.next()).toMatchObject({ id: 6, error: { code: -32602 } });
			c.request(7, "session/load", { ...open, sessionId });
			const replay = await c.until(7);
			for (const { updates } of [live, replay]) {
				expect(updates.find((u) => u.status === "failed")).toMatchObject({
					rawOutput: { runner: "node", seed: "5", reused: false, exitCode: 1, counts: { failed: 1 } },
				});
				expect(JSON.stringify(updates)).not.toContain("private-log-string");
				expect(JSON.stringify(updates)).not.toContain("tool-output");
				expect(updates.filter((u) => u.content?.text?.includes("[검증 메모]"))).toHaveLength(1);
			}
			expect(calls).toBe(2);
			await c.close();
		} finally {
			if (c.child.exitCode === null) c.child.kill();
			server.closeAllConnections();
			server.close();
			rmSync(home, { recursive: true, force: true });
		}
	},
	30000,
);

it("offers one suggestion per successful online chat turn and cancels obsolete work", async () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "abyss-suggestion-")));
	let calls = 0;
	let notify!: () => void;
	const waiting = new Promise<void>((resolve) => {
		notify = resolve;
	});
	const server = createServer((req, res) => {
		req.resume();
		calls++;
		if (calls === 4) {
			notify();
			return;
		}
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		const content = calls === 2 ? "테스트도 실행해줘" : "ok";
		res.end(
			"data: " +
				JSON.stringify({
					id: "r",
					choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
					usage: { prompt_tokens: 20, completion_tokens: 3 },
				}) +
				"\n\ndata: [DONE]\n\n",
		);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error();
	writeFileSync(
		join(home, "providers.json"),
		JSON.stringify({
			defaultModel: "local/demo",
			predictionModel: "local/demo",
			profiles: [
				{
					enabled: true,
					id: "local",
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:" + address.port,
					models: [{ id: "demo", contextWindow: 32000, maxTokens: 1024 }],
				},
			],
		}),
	);
	const c = mockClient(home, true);
	try {
		await c.start();
		c.request(2, "session/new", { cwd: home, mcpServers: [] });
		const { sessionId, configOptions } = (await c.next()).result;
		expect(configOptions).toContainEqual(expect.objectContaining({ id: "model", currentValue: "faux/faux-1" }));
		const predict = (id: number) => c.request(id, "_abyss/predict", { sessionId });
		c.prompt(3, sessionId);
		c.answer(await c.permission(sessionId), "allow");
		await c.until(3);
		predict(4);
		expect((await c.next()).result).toBeNull();
		expect(calls).toBe(0);
		for (const [configId, value] of [
			["mode", "chat"],
			["model", "local/demo"],
		]) {
			c.request(5, "session/set_config_option", { sessionId, configId, value });
			expect((await c.next()).result).toBeDefined();
		}
		predict(6);
		expect((await c.next()).result).toBeNull();
		c.prompt(7, sessionId);
		expect((await c.until(7)).frame.result).toMatchObject({ stopReason: "end_turn" });
		predict(8);
		expect((await c.next()).result).toEqual({ id: expect.any(String), text: "테스트도 실행해줘" });
		predict(9);
		expect((await c.next()).result).toBeNull();
		expect(calls).toBe(2);
		c.prompt(10, sessionId);
		await c.until(10);
		predict(11);
		await waiting;
		c.prompt(12, sessionId);
		expect(await c.next()).toMatchObject({ id: 11, result: null });
		expect((await c.until(12)).frame.result).toMatchObject({ stopReason: "end_turn" });
		expect(calls).toBe(5);
		await c.close();
	} finally {
		c.child.kill();
		server.closeAllConnections();
		server.close();
		rmSync(home, { recursive: true, force: true });
	}
}, 15000);

it("advertises native steering support in initialize", async () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "abyss-steer-init-")));
	const c = mockClient(home, true);
	try {
		c.request(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
		expect(await c.next()).toMatchObject({
			id: 1,
			result: { _meta: { steering: { supported: true } } },
		});
		await c.close();
	} finally {
		if (c.child.exitCode === null) c.child.kill();
		rmSync(home, { recursive: true, force: true });
	}
});

it("returns promptRequired for steering when no turn is active and rejects invalid requests", async () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "abyss-steer-idle-")));
	const c = mockClient(home, true);
	try {
		await c.start();
		c.request(2, "session/new", { cwd: home, mcpServers: [] });
		const { sessionId } = (await c.next()).result;
		c.steer(3, sessionId);
		expect((await c.next()).result).toEqual({ outcome: "promptRequired", queue: "steering" });
		c.steer(4, "missing-session");
		expect(await c.next()).toMatchObject({ id: 4, error: { code: -32602 } });
		c.request(5, "_session/steering", { sessionId, prompt: [{ type: "text", text: "   " }] });
		expect(await c.next()).toMatchObject({ id: 5, error: { code: -32602 } });
		await c.close();
	} finally {
		if (c.child.exitCode === null) c.child.kill();
		rmSync(home, { recursive: true, force: true });
	}
});

it("injects steering into the live HTTP turn, streams the steered reply, and persists both user messages", async () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "abyss-steer-live-")));
	const requests: unknown[] = [];
	let releaseFirst!: () => void;
	const release = new Promise<void>((resolve) => {
		releaseFirst = resolve;
	});
	let markFirst!: () => void;
	const firstStarted = new Promise<void>((resolve) => {
		markFirst = resolve;
	});
	let markSecond!: () => void;
	const secondStarted = new Promise<void>((resolve) => {
		markSecond = resolve;
	});
	const server = createServer((req, res) => {
		let body = "";
		req.on("data", (chunk) => {
			body += chunk;
		});
		req.on("end", () => {
			requests.push(JSON.parse(body));
			if (requests.length === 1) {
				res.writeHead(200, { "Content-Type": "text/event-stream" });
				res.write(
					`data: ${JSON.stringify({ id: "r1", model: "demo", choices: [{ index: 0, delta: { role: "assistant", content: "first " }, finish_reason: null }] })}\n\n`,
				);
				markFirst();
				void release.then(() => {
					res.end(
						`data: ${JSON.stringify({ id: "r1", model: "demo", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`,
					);
				});
				return;
			}
			markSecond();
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			res.end(
				`data: ${JSON.stringify({ id: "r2", model: "demo", choices: [{ index: 0, delta: { role: "assistant", content: "steered reply" }, finish_reason: "stop" }], usage: { prompt_tokens: 30, completion_tokens: 4 } })}\n\ndata: [DONE]\n\n`,
			);
		});
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error();
	writeFileSync(
		join(home, "providers.json"),
		JSON.stringify({
			profiles: [
				{
					enabled: true,
					id: "local",
					api: "openai-completions",
					baseUrl: `http://127.0.0.1:${address.port}`,
					models: [{ id: "demo", contextWindow: 32000, maxTokens: 1024 }],
				},
			],
		}),
	);
	const c = mockClient(home, true);
	let reload: ReturnType<typeof mockClient> | undefined;
	try {
		await c.start();
		c.request(2, "session/new", { cwd: home, mcpServers: [] });
		const { sessionId } = (await c.next()).result;
		c.request(3, "session/set_config_option", { sessionId, configId: "model", value: "local/demo" });
		expect((await c.next()).result).toBeDefined();
		c.prompt(4, sessionId, "initial task");
		await firstStarted;
		c.steer(5, sessionId, "steer direction");
		const steered = await c.until(5);
		expect(steered.frame.result).toEqual({ outcome: "injected", queue: "steering" });
		releaseFirst();
		await secondStarted;
		const live = await c.until(4);
		expect(live.frame.result.stopReason).toBe("end_turn");
		const updates = [...steered.updates, ...live.updates];
		expect(updates.some((u) => u.sessionUpdate === "user_message_chunk")).toBe(false);
		expect(
			updates
				.filter((u) => u.sessionUpdate === "agent_message_chunk")
				.map((u) => u.content.text)
				.join(""),
		).toBe("first steered reply");
		expect(JSON.stringify(requests[1])).toContain("initial task");
		expect(JSON.stringify(requests[1])).toContain("steer direction");
		await c.close();

		reload = mockClient(home, true);
		await reload.start();
		reload.request(6, "session/load", { cwd: home, mcpServers: [], sessionId });
		const replay = await reload.until(6);
		expect(
			replay.updates
				.filter((u) => u.sessionUpdate === "user_message_chunk")
				.map((u) => u.content.text),
		).toEqual(["initial task", "steer direction"]);
		await reload.close();
	} finally {
		if (c.child.exitCode === null) c.child.kill();
		if (reload && reload.child.exitCode === null) reload.child.kill();
		server.closeAllConnections();
		server.close();
		rmSync(home, { recursive: true, force: true });
	}
}, 30000);

it("settles a cancelled streaming HTTP turn cleanly and allows immediate prompt and steering", async () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "abyss-cancel-stream-")));
	let calls = 0;
	let markFirst!: () => void;
	const firstStarted = new Promise<void>((resolve) => {
		markFirst = resolve;
	});
	const server = createServer((req, res) => {
		req.on("data", () => {});
		req.on("end", () => {
			calls++;
			if (calls === 1) {
				res.writeHead(200, { "Content-Type": "text/event-stream" });
				res.write(
					`data: ${JSON.stringify({ id: "r1", model: "demo", choices: [{ index: 0, delta: { role: "assistant", content: "partial " }, finish_reason: null }] })}\n\n`,
				);
				markFirst();
				return;
			}
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			res.end(
				`data: ${JSON.stringify({ id: "r2", model: "demo", choices: [{ index: 0, delta: { role: "assistant", content: "after cancel" }, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 3 } })}\n\ndata: [DONE]\n\n`,
			);
		});
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error();
	writeFileSync(
		join(home, "providers.json"),
		JSON.stringify({
			profiles: [
				{
					enabled: true,
					id: "local",
					api: "openai-completions",
					baseUrl: `http://127.0.0.1:${address.port}`,
					models: [{ id: "demo", contextWindow: 32000, maxTokens: 1024 }],
				},
			],
		}),
	);
	const c = mockClient(home, true);
	try {
		await c.start();
		c.request(2, "session/new", { cwd: home, mcpServers: [] });
		const { sessionId } = (await c.next()).result;
		c.request(3, "session/set_config_option", { sessionId, configId: "model", value: "local/demo" });
		expect((await c.next()).result).toBeDefined();
		c.prompt(4, sessionId, "stream until cancelled");
		await firstStarted;
		expect(await c.next()).toMatchObject({
			method: "session/update",
			params: {
				sessionId,
				update: { sessionUpdate: "agent_message_chunk", content: { text: "partial " } },
			},
		});
		c.cancel(sessionId);
		const cancelled = await c.until(4);
		expect(cancelled.frame.error).toBeUndefined();
		expect(cancelled.frame.result).toMatchObject({ stopReason: "cancelled" });
		c.steer(5, sessionId, "ignored");
		expect((await c.next()).result).toEqual({ outcome: "promptRequired", queue: "steering" });
		c.prompt(6, sessionId, "follow up");
		const follow = await c.until(6);
		expect(follow.frame.result).toMatchObject({ stopReason: "end_turn" });
		expect(
			follow.updates
				.filter((u) => u.sessionUpdate === "agent_message_chunk")
				.map((u) => u.content.text)
				.join(""),
		).toBe("after cancel");
		await c.close();
	} finally {
		if (c.child.exitCode === null) c.child.kill();
		server.closeAllConnections();
		server.close();
		rmSync(home, { recursive: true, force: true });
	}
}, 30000);

it("auto-approves read-only inspection tools over ACP while still gating write tools", async () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "abyss-acp-readonly-")));
	writeFileSync(join(home, "hello.txt"), "sentinel-value");
	let round = 0;
	const server = createServer((req, res) => {
		req.resume();
		round++;
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		if (round === 1) {
			const tool = {
				index: 0,
				id: "call-read",
				type: "function",
				function: { name: "read", arguments: JSON.stringify({ path: "hello.txt" }) },
			};
			res.end(
				`data: ${JSON.stringify({ id: "r1", model: "demo", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [tool] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`,
			);
			return;
		}
		if (round === 2) {
			const tool = {
				index: 0,
				id: "call-write",
				type: "function",
				function: { name: "write", arguments: JSON.stringify({ path: "out.txt", content: "blocked" }) },
			};
			res.end(
				`data: ${JSON.stringify({ id: "r2", model: "demo", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [tool] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 15, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`,
			);
			return;
		}
		res.end(
			`data: ${JSON.stringify({ id: "r3", model: "demo", choices: [{ index: 0, delta: { role: "assistant", content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`,
		);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error();
	writeFileSync(
		join(home, "providers.json"),
		JSON.stringify({
			profiles: [
				{
					enabled: true,
					id: "local",
					api: "openai-completions",
					baseUrl: `http://127.0.0.1:${address.port}`,
					models: [{ id: "demo", contextWindow: 32000, maxTokens: 1024 }],
				},
			],
		}),
	);
	const c = mockClient(home, true);
	try {
		await c.start();
		c.request(2, "session/new", { cwd: home, mcpServers: [] });
		const { sessionId } = (await c.next()).result;
		c.request(3, "session/set_config_option", { sessionId, configId: "model", value: "local/demo" });
		expect((await c.next()).result).toBeDefined();
		c.prompt(4, sessionId, "inspect and write");
		// Read tool must run immediately without session/request_permission:
		expect(await c.next()).toMatchObject({
			method: "session/update",
			params: { sessionId, update: { sessionUpdate: "tool_call", title: "read", status: "pending" } },
		});
		expect(await c.next()).toMatchObject({
			method: "session/update",
			params: { sessionId, update: { sessionUpdate: "tool_call_update", status: "in_progress" } },
		});
		expect(await c.next()).toMatchObject({
			method: "session/update",
			params: { sessionId, update: { sessionUpdate: "tool_call_update", status: "completed" } },
		});
		// Write tool must still request permission:
		const askId = await c.permission(sessionId);
		c.answer(askId, "deny");
		const end = await c.until(4);
		expect(end.frame.result).toMatchObject({ stopReason: "refusal" });
		await c.close();
	} finally {
		c.child.kill();
		server.closeAllConnections();
		server.close();
		rmSync(home, { recursive: true, force: true });
	}
}, 15000);

it("allows out-of-workspace write and unconfined bash in ACP when --no-write-scope or ABYSS_NO_WRITE_SCOPE=1 is set", async () => {
	for (const mode of ["flag", "env"] as const) {
		const home = realpathSync(mkdtempSync(join(tmpdir(), `abyss-acp-noscope-${mode}-`)));
		const cwd = join(home, "project");
		mkdirSync(cwd, { recursive: true });
		const outsideWrite = join(home, "outside-acp-write.txt");
		const outsideBash = join(home, "outside-acp-bash.txt");
		let calls = 0;
		const server = createServer((req, res) => {
			req.resume();
			calls++;
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			if (calls === 1) {
				const tool = {
					index: 0,
					id: "call-w",
					type: "function",
					function: { name: "write", arguments: JSON.stringify({ path: outsideWrite, content: "acp-unconfined" }) },
				};
				res.end(
					`data: ${JSON.stringify({ id: "r1", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [tool] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`,
				);
				return;
			}
			if (calls === 2) {
				const tool = {
					index: 0,
					id: "call-b",
					type: "function",
					function: {
						name: "bash",
						arguments: JSON.stringify({ command: `printf acp-bash > ${JSON.stringify(outsideBash)}` }),
					},
				};
				res.end(
					`data: ${JSON.stringify({ id: "r2", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [tool] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 15, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`,
				);
				return;
			}
			res.end(
				`data: ${JSON.stringify({ id: "r3", choices: [{ index: 0, delta: { role: "assistant", content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`,
			);
		});
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("No loopback address");
		writeFileSync(
			join(home, "providers.json"),
			JSON.stringify({
				profiles: [
					{
						enabled: true,
						id: "local",
						api: "openai-completions",
						baseUrl: `http://127.0.0.1:${address.port}`,
						models: [{ id: "demo", contextWindow: 32000, maxTokens: 1024 }],
					},
				],
			}),
		);
		const c = mockClient(
			home,
			true,
			mode === "flag" ? ["--no-write-scope"] : [],
			mode === "env" ? { ABYSS_NO_WRITE_SCOPE: "1" } : {},
		);
		try {
			await c.start();
			c.request(2, "session/new", { cwd, mcpServers: [] });
			const { sessionId } = (await c.next()).result;
			c.request(3, "session/set_config_option", { sessionId, configId: "model", value: "local/demo" });
			expect((await c.next()).result).toBeDefined();
			c.prompt(4, sessionId, "write and bash outside");
			c.answer(await c.permission(sessionId), "allow");
			// Wait for tool_call_update in_progress and completed before next permission
			expect(await c.next()).toMatchObject({
				method: "session/update",
				params: { sessionId, update: { sessionUpdate: "tool_call_update", status: "in_progress" } },
			});
			expect(await c.next()).toMatchObject({
				method: "session/update",
				params: { sessionId, update: { sessionUpdate: "tool_call_update", status: "completed" } },
			});
			c.answer(await c.permission(sessionId), "allow");
			const end = await c.until(4);
			expect(end.frame.result).toMatchObject({ stopReason: "end_turn" });
			expect(readFileSync(outsideWrite, "utf8")).toBe("acp-unconfined");
			expect(readFileSync(outsideBash, "utf8")).toBe("acp-bash");
			await c.close();
		} finally {
			if (c.child.exitCode === null) c.child.kill();
			server.closeAllConnections();
			server.close();
			rmSync(home, { recursive: true, force: true });
		}
	}
}, 30000);
