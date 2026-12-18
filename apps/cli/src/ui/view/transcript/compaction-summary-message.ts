import type { CompactionSummaryMessage } from "@abyss/coding-agent";
import { getMarkdownTheme, keyText, theme } from "@abyss/coding-agent";
import { Box, isIncrementalRenderDisabled, Markdown, type MarkdownTheme, Spacer, Text } from "@abyss/pi-tui";
import { renderStepDialogFrame } from "../dialogs/step-dialog.ts";
import { RenderLineCache } from "./render-line-cache.ts";

/**
 * Component that renders a compaction message with collapsed/expanded state.
 * Uses same background color as custom messages for visual consistency.
 */
export class CompactionSummaryMessageComponent extends Box {
	private expanded = false;
	private readonly korean: boolean;
	private message: CompactionSummaryMessage;
	private markdownTheme: MarkdownTheme;
	private readonly presentation: "native" | "step";
	private readonly stepCache = new RenderLineCache();
	/** Bumped by every state change so the Step frame is only rebuilt when it must be. */
	private contentVersion = 0;

	constructor(
		message: CompactionSummaryMessage,
		markdownTheme: MarkdownTheme = getMarkdownTheme(),
		options: { korean?: boolean; presentation?: "native" | "step" } = {},
	) {
		super(1, 1, (t) => theme.bg("customMessageBg", t));
		this.message = message;
		this.korean = !!options.korean;
		this.markdownTheme = markdownTheme;
		this.presentation = options.presentation ?? "native";
		this.updateDisplay();
	}

	setExpanded(expanded: boolean): void {
		this.expanded = expanded;
		this.updateDisplay();
	}

	override invalidate(): void {
		super.invalidate();
		this.contentVersion += 1;
		this.updateDisplay();
	}

	private updateDisplay(): void {
		this.contentVersion += 1;
		this.clear();

		const tokenStr = this.message.tokensBefore.toLocaleString();
		const label = theme.fg("customMessageLabel", `\x1b[1m[${this.korean ? "대화 압축" : "compaction"}]\x1b[22m`);
		this.addChild(new Text(label, 0, 0));
		this.addChild(new Spacer(1));

		if (this.expanded) {
			const header = this.korean ? `**압축 전 ${tokenStr} 토큰**\n\n` : `**Compacted from ${tokenStr} tokens**\n\n`;
			this.addChild(
				new Markdown(header + this.message.summary, 0, 0, this.markdownTheme, {
					color: (text: string) => theme.fg("customMessageText", text),
				}),
			);
		} else {
			this.addChild(
				new Text(
					theme.fg(
						"customMessageText",
						this.korean ? `압축 전 ${tokenStr} 토큰 (` : `Compacted from ${tokenStr} tokens (`,
					) +
						theme.fg("dim", keyText("app.tools.expand")) +
						theme.fg("customMessageText", this.korean ? " 펼치기)" : " to expand)"),
					0,
					0,
				),
			);
		}
	}

	override render(width: number): string[] {
		if (this.presentation !== "step") return super.render(width);
		const safeWidth = Math.max(1, Math.floor(width));
		if (safeWidth < 8) return super.render(safeWidth);
		if (!isIncrementalRenderDisabled() && this.stepCache.matches(safeWidth, this.contentVersion)) {
			return this.stepCache.get();
		}
		const contentWidth = Math.max(1, safeWidth - 4);
		const tokenStr = this.message.tokensBefore.toLocaleString();
		const rows: string[] = [
			theme.fg(
				"accent",
				theme.bold(this.korean ? `● 대화 압축 · 압축 전 ${tokenStr} 토큰` : `● Compaction · ${tokenStr} tokens`),
			),
		];
		if (this.expanded) {
			const markdown = this.children[this.children.length - 1];
			if (markdown) rows.push(...trimRows(markdown.render(contentWidth)));
		} else {
			rows.push(
				theme.fg(
					"muted",
					this.korean
						? `${keyText("app.tools.expand")} 요약 펼치기`
						: `Compacted from ${tokenStr} tokens (${keyText("app.tools.expand")} to expand)`,
				),
			);
		}
		return this.stepCache.store(safeWidth, this.contentVersion, renderStepDialogFrame(rows, safeWidth));
	}
}

function trimRows(rows: string[]): string[] {
	let start = 0;
	while (start < rows.length && rows[start]?.trim() === "") start += 1;
	let end = rows.length;
	while (end > start && rows[end - 1]?.trim() === "") end -= 1;
	return rows.slice(start, end);
}
