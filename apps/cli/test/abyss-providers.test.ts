import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { it, expect } from "vitest";
import { shellWriteScopeAvailable } from "./support/shell-write-scope.ts";

const price = { version: "fixture", input: 2, output: 4, cacheRead: 1, cacheWrite: 3, cacheWrite1h: 5 };
const model = { id: "chat/one", contextWindow: 32000, maxTokens: 1024, usdPerMillion: price };
const completions = ["deepseek", "stepfun", "glm", "qwen", "minimax", "gateway"];
function stream(path: string) {
	if (path.endsWith("/messages")) {
		return [
			{
				type: "message_start",
				message: {
					id: "msg",
					type: "message",
					role: "assistant",
					model: model.id,
					content: [],
					usage: {
						input_tokens: 70,
						output_tokens: 1,
						cache_read_input_tokens: 20,
						cache_creation_input_tokens: 10,
						cache_creation: { ephemeral_1h_input_tokens: 4 },
					},
				},
			},
			{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
			{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
			{ type: "content_block_stop", index: 0 },
			{
				type: "message_delta",
				delta: { stop_reason: "end_turn" },
				usage: { output_tokens: 10, output_tokens_details: { thinking_tokens: 3 } },
			},
			{ type: "message_stop" },
		]
			.map((event) => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n")
			.join("");
	}
	if (path.endsWith("/responses")) {
		const item = { id: "msg", type: "message", role: "assistant", content: [] };
		const output = { ...item, content: [{ type: "output_text", text: "ok", annotations: [] }] };
		return [
			{ type: "response.created", response: { id: "r", model: model.id, status: "in_progress", output: [] } },
			{ type: "response.output_item.added", output_index: 0, item },
			{
				type: "response.content_part.added",
				output_index: 0,
				content_index: 0,
				item_id: "msg",
				part: { type: "output_text", text: "", annotations: [] },
			},
			{ type: "response.output_text.delta", output_index: 0, content_index: 0, item_id: "msg", delta: "ok" },
			{ type: "response.output_item.done", output_index: 0, item: output },
			{
				type: "response.completed",
				response: {
					id: "r",
					model: model.id,
					status: "completed",
					output: [output],
					usage: {
						input_tokens: 100,
						output_tokens: 10,
						total_tokens: 110,
						input_tokens_details: { cached_tokens: 20, cache_write_tokens: 10 },
						output_tokens_details: { reasoning_tokens: 3 },
					},
				},
			},
		]
			.map((event) => "data: " + JSON.stringify(event) + "\n\n")
			.join("");
	}
	const usage = {
		prompt_tokens: 100,
		completion_tokens: 10,
		prompt_tokens_details: { cached_tokens: path.startsWith("/deepseek/") ? undefined : 20, cache_write_tokens: 10 },
		prompt_cache_hit_tokens: 20,
		completion_tokens_details: { reasoning_tokens: 3 },
	};
	return (
		[
			{ choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] },
			{ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage },
			{ choices: [], usage },
		]
			.map(
				(chunk) =>
					"data: " +
					JSON.stringify({ id: "r", model: model.id, object: "chat.completion.chunk", ...chunk }) +
					"\n\n",
			)
			.join("") + "data: [DONE]\n\n"
	);
}

it("selects only enabled profiles, reconciles streamed usage once and keeps discovery explicit", async () => {
	const home = mkdtempSync(join(tmpdir(), "abyss-providers-"));
	const calls: string[] = [];
	let deepseekBody = "";
	let fail = false;
	let mode: "normal" | "missing" | "partial" | "error" = "normal";
	const server = createServer((req, res) => {
		const path = req.url ?? "";
		calls.push(path);
		if (path.startsWith("/deepseek/"))
			req.on("data", (chunk) => {
				deepseekBody += chunk;
			});
		req.resume();
		if (path.endsWith("/models")) {
			res.writeHead(fail ? 503 : 200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ data: [{ id: model.id }, { id: "untrusted" }] }));
			return;
		}
		if (mode === "error") {
			res.writeHead(400, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ error: { message: "private-server-error" } }));
			return;
		}
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		if (mode === "missing") {
			res.end(
				'data: {"id":"r","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
			);
			return;
		}
		if (mode === "partial") {
			res.end(
				'data: {"id":"r","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":8}}\n\ndata: [DONE]\n\n',
			);
			return;
		}
		res.end(stream(path));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error();
	const base = "http://127.0.0.1:" + address.port;
	const run = (...args: string[]) =>
		promisify(execFile)(process.execPath, [fileURLToPath(new URL("../dist/abyss.js", import.meta.url)), ...args], {
			cwd: home,
			env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, ABYSS_HOME: home },
			timeout: 15000,
		});
	const profiles = [...completions, "anthropic", "openai", "inactive", "remote"].map((id) => ({
		id,
		enabled: id !== "inactive",
		api: id === "anthropic" ? "anthropic-messages" : id === "openai" ? "openai-responses" : "openai-completions",
		baseUrl: base + "/" + id,
		models: [model],
		discovery: ["remote", "inactive"].includes(id) ? "remote" : "static",
	}));
	const write = () =>
		writeFileSync(join(home, "providers.json"), JSON.stringify({ profiles, defaultModel: "deepseek/chat/one" }));
	try {
		write();
		const available = JSON.parse((await run("--models")).stdout);
		expect(available.models).toHaveLength(9);
		expect(available.defaultModel).toBe("faux/faux-1");
		expect((await run("hello")).stdout.trim()).toBe("Fake turn 1: hello");
		await expect(run("--refresh", "inactive")).rejects.toThrow("활성 원격 공급자");
		await expect(run("--model", "inactive/chat/one", "hello")).rejects.toThrow("사용할 수 없");
		expect(calls).toEqual([]);
		const refreshed = JSON.parse((await run("--refresh", "remote")).stdout);
		expect(refreshed.models).toContain("remote/chat/one");
		expect(refreshed.models).toHaveLength(10);
		fail = true;
		await expect(run("--refresh", "remote")).rejects.toThrow("이전 목록을 유지");
		const stale = JSON.parse((await run("--models")).stdout);
		expect(stale.discovery.at(-1).failedAt).toBeGreaterThan(0);
		expect(stale.models).toEqual(refreshed.models);
		expect(calls).toEqual(["/remote/models", "/remote/models"]);
		let saved = "";
		for (const id of [...completions, "anthropic", "openai"]) {
			const { stdout, stderr } = await run("--model", id + "/" + model.id, "--usage", "private-prompt");
			expect(stdout.trim(), id).toBe("ok");
			if (id === "deepseek") {
				expect(JSON.parse(deepseekBody).messages[0].content).toContain("Be direct and concise.");
			}
			const report = JSON.parse(stderr.trim().split("\n").at(-1) ?? "");
			expect(stderr).not.toContain("private-prompt");
			expect(stderr).not.toContain(base);
			expect(report.attempts).toHaveLength(1);
			expect(report.attempts[0], id).toMatchObject({
				tokens: { input: 70, output: 10, cacheRead: 20, cacheWrite: 10, reasoning: 3, totalTokens: 110 },
				priceVersion: "fixture",
				costSource: "catalog-estimate",
			});
			expect(report.estimatedUsd, id).toBeCloseTo((id === "anthropic" ? 238 : 230) / 1e6, 10);
			if (id === "anthropic") expect(report.attempts[0].tokens.cacheWrite1h).toBe(4);
			saved = report.sessionId;
		}
		expect(calls.slice(2)).toEqual([
			...completions.map((id) => "/" + id + "/chat/completions"),
			"/anthropic/v1/messages",
			"/openai/responses",
		]);
		expect((await run("--resume", saved, "again")).stdout.trim()).toBe("ok");
		expect(calls.at(-1)).toBe("/openai/responses");
		const summary = JSON.parse((await run("--usage", "--resume", saved)).stdout);
		expect(summary).toMatchObject({
			recordedTurns: 2,
			attempts: 2,
			totalTokens: 220,
			observed: { input: 140, output: 20, cacheRead: 40, cacheWrite: 20 },
		});
		expect(summary.estimatedUsd).toBeCloseTo(460 / 1e6, 10);
		mode = "missing";
		const missing = await run("--model", "gateway/chat/one", "--usage", "test");
		const unknown = JSON.parse(missing.stderr.trim().split("\n").at(-1) ?? "");
		expect(unknown).toMatchObject({
			totalTokens: null,
			estimatedUsd: null,
			attempts: [{ status: "missing", tokens: null, usd: null }],
		});
		mode = "partial";
		const partial = await run("--model", "gateway/chat/one", "--usage", "test");
		expect(JSON.parse(partial.stderr.trim().split("\n").at(-1) ?? "")).toMatchObject({
			totalTokens: null,
			estimatedUsd: null,
			attempts: [{ status: "partial", tokens: { input: 8 } }],
		});
		mode = "error";
		await expect(run("--model", "gateway/chat/one", "--usage", "test")).rejects.toMatchObject({
			stderr: expect.stringContaining('"httpStatus":400'),
		});
		profiles.forEach((p) => {
			p.enabled = false;
		});
		write();
		await expect(run("--resume", saved, "blocked")).rejects.toThrow("사용할 수 없");
		expect(calls).toHaveLength(14);
		const invalid = { ...profiles[0], enabled: true, apiKey: "must-not-appear" };
		writeFileSync(join(home, "providers.json"), JSON.stringify({ profiles: [invalid] }));
		await expect(run("--models")).rejects.toMatchObject({ stderr: "providers.json 설정이 올바르지 않습니다.\n" });
		writeFileSync(
			join(home, "providers.json"),
			JSON.stringify({
				profiles: [
					{ ...profiles[0], enabled: true, baseUrl: "https://example.invalid/v1", keyEnv: "ABYSS_TEST_API_KEY" },
				],
			}),
		);
		await expect(run("--model", "deepseek/chat/one", "test")).rejects.toThrow("API 키가 없습니다");
	} finally {
		server.close();
		server.closeAllConnections();
		rmSync(home, { recursive: true, force: true });
	}
}, 60000);

it("requires approval by default and executes read, write, edit and shell in explicit YOLO mode", async () => {
	const home = mkdtempSync(join(tmpdir(), "abyss-tools-"));
	const steps = [
		["write", { path: "note.txt", content: "first" }],
		["edit", { path: "note.txt", edits: [{ oldText: "first", newText: "second" }] }],
		["read", { path: "note.txt" }],
		["bash", { command: "printf shell-ok" }],
	] as const;
	const calls: string[] = [];
	const observations: string[] = [];
	const server = createServer(async (req, res) => {
		let data = "";
		for await (const part of req) data += part;
		const body = JSON.parse(data);
		const last = body.messages.at(-1);
		if (last.role === "tool") observations.push(last.content);
		const index = last.role === "user" ? 0 : observations.length;
		const step = steps[index];
		calls.push(data);
		const delta = step
			? {
					tool_calls: [
						{
							index: 0,
							id: `call-${index}`,
							type: "function",
							function: { name: step[0], arguments: JSON.stringify(step[1]) },
						},
					],
				}
			: { content: "done" };
		const chunk = {
			id: "mock",
			model: model.id,
			choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: step ? "tool_calls" : "stop" }],
		};
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
	});
	try {
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("Missing fixture address");
		const profile = {
			id: "mock",
			enabled: true,
			api: "openai-completions",
			baseUrl: `http://127.0.0.1:${address.port}`,
			models: [model],
		};
		writeFileSync(
			join(home, "providers.json"),
			JSON.stringify({ profiles: [profile], defaultModel: "mock/chat/one" }),
		);
		const entry = fileURLToPath(new URL("../dist/abyss.js", import.meta.url));
		const run = (...args: string[]) =>
			promisify(execFile)(process.execPath, [entry, "--model", "mock/chat/one", ...args, "work"], {
				cwd: home,
				timeout: 15000,
				env: { HOME: home, USERPROFILE: home, ABYSS_HOME: home, PATH: process.env.PATH },
			});
		await expect(run()).rejects.toMatchObject({ stderr: expect.stringContaining("승인이 필요합니다") });
		expect(existsSync(join(home, "note.txt"))).toBe(false);
		const first = JSON.parse(calls[0]!);
		expect(first.messages[0].content).toContain("Abyss");
		expect(first.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(
			expect.arrayContaining(["read", "ls", "edit", "write", "bash", "find", "grep", "spawn_subagent"]),
		);
		expect((await run("--yolo")).stdout.trim()).toBe("done");
		expect(readFileSync(join(home, "note.txt"), "utf8")).toBe("second");
		expect(observations[2]).toContain("second");
		if (shellWriteScopeAvailable()) expect(observations[3]).toContain("shell-ok");
		// Without a usable sandbox the tool refuses the shell call instead of running it.
		else expect(observations[3]).toContain("쓰기 범위를 강제할 수 없습니다");
	} finally {
		server.close();
		rmSync(home, { recursive: true, force: true });
	}
}, 40000);
