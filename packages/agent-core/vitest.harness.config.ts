import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const telemetrySrcIndex = fileURLToPath(new URL("../telemetry/src/index.ts", import.meta.url));
const aiSrcIndex = fileURLToPath(new URL("../providers/src/index.ts", import.meta.url));
const aiSrcCompat = fileURLToPath(new URL("../providers/src/compat.ts", import.meta.url));
const agentSrcIndex = fileURLToPath(new URL("../agent-core/src/index.ts", import.meta.url));

export default defineConfig({
	test: {
		globals: true,
		environment: "node",
		testTimeout: 30000,
		include: ["test/harness/**/*.test.ts"],
		coverage: {
			provider: "v8",
			all: true,
			include: ["src/harness/**/*.ts", "src/agent.ts", "src/agent-loop.ts"],
			exclude: ["src/**/*.d.ts"],
			reporter: ["text", "html", "lcov"],
			reportsDirectory: "coverage/harness",
		},
	},
	resolve: {
		alias: [
			{ find: /^@abyss\/telemetry$/, replacement: telemetrySrcIndex },
			{ find: /^@abyss\/agent-core$/, replacement: agentSrcIndex },
			{ find: /^@abyss\/providers$/, replacement: aiSrcIndex },
			{ find: /^@abyss\/providers\/compat$/, replacement: aiSrcCompat },
		],
	},
});
