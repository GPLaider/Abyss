import { stripTerminalSequences, visibleWidth } from "@abyss/pi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WHALE_FRAMES, WHALE_FRAME_MS, WHALE_ROWS, BRAND_COLUMNS, abyssBanner, whale } from "../src/shared/abyss-brand.ts";
import { AbyssWelcomeComponent } from "../src/ui/view/chrome/abyss-welcome.ts";
import { initTheme } from "../../../packages/coding-agent/src/theme/theme.ts";

afterEach(() => {
	vi.useRealTimers();
	initTheme("dark");
});

describe("AbyssWelcomeComponent", () => {
	it("renders the branded rounded identity block", () => {
		initTheme("step-blue");
		const component = new AbyssWelcomeComponent(() => ({
			version: "0.1.0",
			model: "step-model",
			thinkingLevel: "high",
			workspaceRoot: "/tmp/project",
		}));
		component.setFirstMessageHint(true);
		const lines = component.render(140);

		// Wide terminal: the wordmark strip sits above the framed info box.
		expect(lines[0]).not.toContain("╭");
		expect(lines[WHALE_ROWS + 1]).toContain("╭");
		expect(lines[WHALE_ROWS + 1]).toContain("v0.1.0"); // version rides in the border title
		// The wordmark art replaces the literal title text.
		expect(lines.join("\n")).not.toContain("Step CLI");
		expect(lines.join("\n")).toContain("step-model · 높음");
		expect(lines.join("\n")).toContain("작업 폴더");
		expect(lines.at(-2)).toContain("첫 메시지를 보내면 새 세션이 시작됩니다.");
		for (const line of lines.slice(0, -2)) {
			if (line.length > 0) expect(visibleWidth(line)).toBeLessThanOrEqual(140);
		}
	});

	it("shows reasoning off explicitly", () => {
		initTheme("step-blue");
		const component = new AbyssWelcomeComponent(() => ({
			model: "step-model",
			thinkingLevel: "off",
			workspaceRoot: "/tmp/project",
		}));

		const output = component.render(80).join("\n");
		expect(output).toContain("step-model · 추론 끔");
		expect(output).not.toContain("step-model · off");
	});

	it("shows the session command and a separate one-turn example when Ultracode is available", () => {
		initTheme("step-blue");
		const component = new AbyssWelcomeComponent(() => ({
			workspaceRoot: "/tmp/project",
			ultracodeAvailable: true,
		}));

		const output = component.render(120).map(stripTerminalSequences).join("\n");
		expect(output).toContain("/ultracode on");
		expect(output).toContain("이 세션에서 병렬 에이전트를 사용합니다.");
		expect(output).toContain("한 번만 실행하려면 ultracode: 작업");
	});

	it.each([false, undefined])("omits the Ultracode tip when availability is %s", (ultracodeAvailable) => {
		initTheme("step-blue");
		const component = new AbyssWelcomeComponent(() => ({
			workspaceRoot: "/tmp/project",
			ultracodeAvailable,
		}));

		for (const width of [30, 120]) {
			const output = component.render(width).map(stripTerminalSequences).join("\n");
			expect(output).not.toMatch(/ultracode|ultraloop|parallel subagents/u);
			expect(output).toContain("/cron");
			expect(output).toContain("/goal");
		}
	});

	it("preserves the sampled silhouette and shading at each color depth", () => {
		for (const width of [12, 26, 40]) {
			const full = whale(width, "truecolor");
			const reduced = whale(width, "256color");
			expect(full.map(stripTerminalSequences)).toEqual(reduced.map(stripTerminalSequences));
			expect(full.join("")).toContain("[48;2;");
			expect(reduced.join("")).toContain("[48;5;");
			expect(reduced.join("")).not.toContain(";2;");
			const plain = whale(width, "plain").join("\n");
			expect(plain).not.toContain("\x1b");
			expect(plain).toMatch(/[▒▓]/u);
			for (const row of full) expect(visibleWidth(row)).toBeLessThanOrEqual(width);
		}
		for (const mode of ["plain", "truecolor", "256color"] as const) {
			const rows = abyssBanner(mode);
			expect(rows).toHaveLength(WHALE_ROWS);
			expect(Math.max(...rows.map(visibleWidth))).toBe(BRAND_COLUMNS);
		}
	});

	it("keeps the whale or Abyss badge visible across terminal resizes", () => {
		initTheme("step-blue");
		const component = new AbyssWelcomeComponent(() => ({ workspaceRoot: "/tmp/고래" }));
		for (const width of [100, 80, 50, 30, 92, 64, 49, 65, 91]) {
			const lines = component.render(width).map(stripTerminalSequences);
			const text = lines.join("\n");
			expect(text).not.toContain(" STEP ");
			if (width < BRAND_COLUMNS + 8) expect(text).toContain("ABYSS");
			if (width >= 65) expect(text).toContain("•");
			for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		}
		component.setLogoFrame(null, true);
		expect(component.render(100).map(stripTerminalSequences).join("\n")).not.toContain("•");
	});

	it("reads capability availability again when rendering", () => {
		initTheme("step-blue");
		let ultracodeAvailable = true;
		const component = new AbyssWelcomeComponent(() => ({
			workspaceRoot: "/tmp/project",
			ultracodeAvailable,
		}));

		expect(component.render(120).join("\n")).toContain("/ultracode on");
		ultracodeAvailable = false;
		expect(component.render(120).join("\n")).not.toContain("ultracode");
		ultracodeAvailable = true;
		expect(component.render(120).join("\n")).toContain("/ultracode on");
	});

	it("removes the first-session hint after a message is projected", () => {
		initTheme("step-blue");
		const component = new AbyssWelcomeComponent(() => ({
			workspaceRoot: "/tmp/project",
		}));
		component.setFirstMessageHint(true);
		expect(component.render(40).join("\n")).toContain("첫 메시지");
		component.setFirstMessageHint(false);
		expect(component.render(40).join("\n")).not.toContain("첫 메시지");
	});

	it("requests a render when visibility state changes", () => {
		initTheme("step-blue");
		let renderRequests = 0;
		const component = new AbyssWelcomeComponent(() => ({ workspaceRoot: "/tmp/project" }), {
			requestRender: () => renderRequests++,
		});

		component.setFirstMessageHint(true);
		component.setFirstMessageHint(true);
		component.setVisible(false);
		component.setVisible(false);
		component.setVisible(true);

		expect(renderRequests).toBe(3);
	});

	it("stops the logo intro early and settles on the static logo", () => {
		initTheme("step-blue");
		vi.useFakeTimers();
		try {
			let renderRequests = 0;
			const component = new AbyssWelcomeComponent(() => ({ workspaceRoot: "/tmp/project" }), {
				requestRender: () => renderRequests++,
			});

			component.playLogoIntro();
			vi.advanceTimersByTime(400);
			const duringIntro = renderRequests;
			expect(duringIntro).toBeGreaterThan(1);
			const animated = component.render(80).join("\n");

			component.stopLogoIntro();
			expect(renderRequests).toBe(duringIntro + 1);
			const settled = component.render(80).join("\n");
			expect(settled).not.toBe(animated);

			// Every remaining frame would have cost a render. None are left.
			vi.advanceTimersByTime(WHALE_FRAMES * WHALE_FRAME_MS * 2);
			expect(renderRequests).toBe(duringIntro + 1);
			expect(component.render(80).join("\n")).toBe(settled);
		} finally {
			vi.useRealTimers();
		}
	});

	it("swims in with the wordmark, cycles the highlight, then settles and never replays", () => {
		initTheme("step-blue");
		vi.useFakeTimers();
		const requestRender = vi.fn();
		const component = new AbyssWelcomeComponent(() => ({ workspaceRoot: "/tmp/project" }), requestRender);
		const staticRows = component.render(140);
		const plain = staticRows.map(stripTerminalSequences).join("\n");
		// The settled strip carries both the whale and wordmark.
		expect(plain).toContain("▀");
		expect(plain).toContain("▄▄▄▄");

		component.playLogoIntro();
		component.playLogoIntro();
		// During the swim the layout differs from the settled strip and every
		// swim frame repaints.
		let previous = component.render(140).join("\n");
		expect(previous).not.toBe(staticRows.join("\n"));
		for (let frame = 0; frame < WHALE_FRAMES; frame++) {
			vi.advanceTimersByTime(WHALE_FRAME_MS);
			const current = component.render(140).join("\n");
			expect(current).not.toBe(previous);
			previous = current;
		}
		// The highlight keeps moving during the 1600ms intro…
		vi.advanceTimersByTime(WHALE_FRAME_MS);
		expect(component.render(140).join("\n")).not.toBe(previous);
		// …and settle once it elapses.
		vi.advanceTimersByTime(10_000);
		expect(component.render(140)).toEqual(staticRows);
		expect(vi.getTimerCount()).toBe(0);
		component.playLogoIntro();
		component.invalidate();
		component.setVisible(false);
		component.setVisible(true);
		requestRender.mockClear();
		vi.advanceTimersByTime(WHALE_FRAMES * WHALE_FRAME_MS * 3);
		expect(component.render(140)).toEqual(staticRows);
		expect(requestRender).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("does not schedule or repaint after disposal", () => {
		initTheme("step-blue");
		vi.useFakeTimers();
		const requestRender = vi.fn();
		const component = new AbyssWelcomeComponent(() => ({ workspaceRoot: "/tmp/project" }), requestRender);
		component.playLogoIntro();
		vi.advanceTimersByTime(140);
		requestRender.mockClear();
		component.dispose();
		component.dispose();
		component.playLogoIntro();
		vi.advanceTimersByTime(WHALE_FRAMES * WHALE_FRAME_MS * 2);
		expect(requestRender).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("does nothing when stopping an intro that never played", () => {
		initTheme("step-blue");
		let renderRequests = 0;
		const component = new AbyssWelcomeComponent(() => ({ workspaceRoot: "/tmp/project" }), {
			requestRender: () => renderRequests++,
		});

		component.stopLogoIntro();
		expect(renderRequests).toBe(0);
	});

	it.each([false, true])("does not overflow narrow terminals with Ultracode available: %s", (ultracodeAvailable) => {
		initTheme("step-blue");
		const component = new AbyssWelcomeComponent(() => ({
			workspaceRoot: "/tmp/project",
			ultracodeAvailable,
		}));
		for (const width of [1, 4, 7, 8, 11, 30, 46, 47, 58, 59, 60, 80, 100]) {
			for (const line of component.render(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		}
	});
});
