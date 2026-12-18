import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

interface CodingAgentPackageJson {
	bin?: Record<string, string>;
	main: string;
	exports: {
		".": { import: string; types: string };
	};
}

interface CliPackageJson {
	bin: { abyss: string };
}

const packageJson = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as CodingAgentPackageJson;
const cliPackageJson = JSON.parse(
	readFileSync(new URL("../../../apps/cli/package.json", import.meta.url), "utf8"),
) as CliPackageJson;

describe("package distribution entrypoints", () => {
	test("keeps coding-agent as a modular library and exposes the abyss binary from @abyss/cli", () => {
		expect(packageJson.bin).toBeUndefined();
		expect(packageJson.main).toBe("./dist/index.js");
		expect(packageJson.exports["."].import).toBe("./dist/index.js");
		expect(cliPackageJson.bin.abyss).toBe("./dist/abyss.js");
	});
});
