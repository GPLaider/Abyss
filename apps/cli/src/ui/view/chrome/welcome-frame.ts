import { theme } from "@abyss/coding-agent";
import { truncateToWidth, visibleWidth } from "@abyss/pi-tui";
import { formatCwdForFooter, koreanThinkingLevel } from "./footer.ts";

const graphemeSegmenter = new Intl.Segmenter(undefined, {
	granularity: "grapheme",
});

/**
 * The former Step renderer hard-wrapped facts by display columns (rather than
 * word-wrapping). Keep that behavior so long CJK paths and model ids land on
 * the same rows as the old TUI.
 */
function wrapMultiline(text: string, width: number): string[] {
	const budget = Math.max(1, Math.floor(width));
	const output: string[] = [];
	for (const rawLine of text.split(/\r\n|\r|\n/)) {
		if (rawLine.length === 0) {
			output.push("");
			continue;
		}
		let line = "";
		let lineWidth = 0;
		for (const { segment } of graphemeSegmenter.segment(rawLine)) {
			const segmentWidth = visibleWidth(segment);
			if (line.length > 0 && lineWidth + segmentWidth > budget) {
				output.push(line);
				line = "";
				lineWidth = 0;
			}
			// A single wide grapheme cannot fit in the budget. Keep it as a
			// truncated cell rather than looping forever or dropping the value.
			if (segmentWidth > budget) {
				output.push(truncateToWidth(segment, budget, ""));
				continue;
			}
			line += segment;
			lineWidth += segmentWidth;
		}
		output.push(line);
	}
	return output.length > 0 ? output : [""];
}

export function welcomeFrame(
	info: { version?: string; sessionId?: string; model?: string; thinkingLevel?: string; workspaceRoot: string },
	safeWidth: number,
	innerWidth: number,
	headerWidth: number,
	header: string[],
	showFirstMessageHint: boolean,
	border: (text: string) => string,
	welcomeTips: readonly { command: string; description: string }[],
	korean: boolean,
) {
	const muted = (text: string) => theme.fg("muted", text);
	const brand = (text: string) => theme.fg("accent", text);
	const version = info.version?.trim() ?? "";
	const sessionId = info.sessionId?.trim();
	const model = info.model?.trim() || (korean ? "모델 미확인" : "unknown model");
	const raw = info.thinkingLevel?.trim();
	const thinkingLevel = korean && raw ? koreanThinkingLevel(raw) : raw;
	const modelValue =
		thinkingLevel === "off"
			? korean
				? `${model} · 추론 끔`
				: `${model} · reasoning: off`
			: thinkingLevel
				? `${model} · ${thinkingLevel}`
				: model;
	const facts: Array<{ label: string; value: string; highlight: boolean }> = [
		...(sessionId && !showFirstMessageHint
			? [{ label: korean ? "세션" : "session", value: sessionId, highlight: true }]
			: []),
		{ label: korean ? "모델" : "model", value: modelValue, highlight: true },
		{
			label: korean ? "작업 폴더" : "cwd",
			value: formatCwdForFooter(info.workspaceRoot, process.env.HOME || process.env.USERPROFILE),
			highlight: false,
		},
	];
	const labelWidth = Math.max(...facts.map((fact) => visibleWidth(fact.label)));
	for (const fact of facts) {
		const valueLines = wrapMultiline(fact.value, headerWidth - labelWidth - 2);
		for (const line of valueLines) {
			const paintedValue = fact.highlight ? brand(line) : line;
			header.push(`${muted(fact.label + " ".repeat(labelWidth - visibleWidth(fact.label)))}  ${paintedValue}`);
		}
	}
	const borderInnerWidth = Math.max(1, safeWidth - 2);
	const versionLabel =
		version === "" || borderInnerWidth < 4
			? ""
			: truncateToWidth(` ${version.startsWith("v") ? version : `v${version}`} `, borderInnerWidth - 2);
	const top = versionLabel
		? [
				border("╭─"),
				muted(versionLabel),
				border(`${"─".repeat(borderInnerWidth - visibleWidth(versionLabel) - 1)}╮`),
			].join("")
		: border(`╭${"─".repeat(borderInnerWidth)}╮`);
	const bottom = border(`╰${"─".repeat(borderInnerWidth)}╯`);
	const frameRow = (row: string): string => {
		// Match the former TranscriptView: frame first, then clamp the complete
		// styled row to the terminal width. Clipping the body before adding the
		// rails changes where the ellipsis appears on narrow terminals.
		const padding = Math.max(0, innerWidth - visibleWidth(row));
		return `${border("│ ")}${row}${" ".repeat(padding)}${border(" │")}`;
	};
	const tips = ["", muted(korean ? "도움말" : "Tips")];
	const prefixWidth = Math.max(...welcomeTips.map((tip) => visibleWidth(tip.command))) + 2;
	for (const tip of welcomeTips) {
		const prefix = tip.command + " ".repeat(prefixWidth - visibleWidth(tip.command));
		if (innerWidth - prefixWidth < 24) {
			tips.push(...wrapMultiline(tip.command, innerWidth).map(brand));
			tips.push(...wrapMultiline(tip.description, innerWidth - 2).map((line) => `  ${muted(line)}`));
			continue;
		}
		const descriptionLines = wrapMultiline(tip.description, innerWidth - prefixWidth);
		for (const [index, line] of descriptionLines.entries()) {
			tips.push(`${index === 0 ? brand(prefix) : " ".repeat(prefixWidth)}${muted(line)}`);
		}
	}
	const framedTips = tips.map(frameRow);

	return { frameRow, top, bottom, framedTips };
}
