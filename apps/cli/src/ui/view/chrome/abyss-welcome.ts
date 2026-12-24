import { theme } from "@abyss/coding-agent";
import { type Component, sliceByColumn, truncateToWidth, visibleWidth } from "@abyss/pi-tui";
import {
	ABYSS_INK,
	abyssBanner,
	BRAND_COLUMNS,
	MEDIUM_COLUMNS,
	SMALL_COLUMNS,
	WHALE_COLUMNS,
	WHALE_FRAME_MS,
	WHALE_FRAMES,
	whale,
} from "../../../shared/abyss-brand.ts";
import { alignMarkWithBody, paintStepLogoColor } from "./step-logo.ts";
import { welcomeFrame } from "./welcome-frame.ts";

export function paintAbyssBorder(text: string): string {
	return paintStepLogoColor(ABYSS_INK, text);
}

/** Live facts shown in the Abyss session welcome block. */
export interface AbyssWelcomeInfo {
	version?: string;
	model?: string;
	/** Current reasoning level; omitted when the model does not support reasoning. */
	thinkingLevel?: string;
	workspaceRoot: string;
	sessionId?: string;
	/** Whether the workflow tool and Ultracode command are registered for this session. */
	ultracodeAvailable?: boolean;
	abyssShortcuts?: boolean;
}

const WELCOME_MARK_GAP = 2;
const LOGO_INTRO_TOTAL_MS = 1600;
const LOGO_WINK_MS = 180;
const STRIP_MIN_INNER = BRAND_COLUMNS + 4;

const easeOutCubic = (p: number): number => 1 - (1 - p) ** 3;
const WELCOME_MARK_MIN_TEXT_WIDTH = 32;
const FIRST_SESSION_HINT = "첫 메시지를 보내면 새 세션이 시작됩니다.";
const WELCOME_TIPS = [
	{
		command: "/cron",
		description: "예약 작업 조회 및 관리",
	},
	{
		command: "/goal",
		description: "목표를 설정하고 여러 차례에 걸쳐 진행합니다.",
	},
] as const;
const ULTRACODE_TIP = {
	command: "/ultracode on",
	description: "이 세션에서 병렬 에이전트를 사용합니다. 한 번만 실행하려면 ultracode: 작업",
} as const;

function canRenderColor(): boolean {
	const stream = process.stdout;
	return typeof stream.getColorDepth !== "function" || stream.getColorDepth() >= 8;
}

/**
 * Abyss's compact identity block. It owns presentation state only; session facts
 * are read through the supplied getter and never copied into a second authority.
 */
export class AbyssWelcomeComponent implements Component {
	private readonly getInfo: () => AbyssWelcomeInfo;
	private readonly requestRenderCallback: () => void;
	private readonly requestForceRenderCallback: (() => void) | undefined;
	private visible = true;
	private showFirstMessageHint = false;
	private logoFrame: number | null = null;
	private logoWinking = false;
	private logoIntroPlayed = false;
	private disposed = false;
	/** Swim-in start timestamp; null once the strip is settled. */
	private introStartedAt: number | null = null;
	private logoTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(
		getInfo: () => AbyssWelcomeInfo,
		options:
			| (() => void)
			| {
					requestRender?: () => void;
					/** Keep the intro on the existing full-repaint channel. */
					requestForceRender?: () => void;
			  } = {},
	) {
		this.getInfo = getInfo;
		this.requestRenderCallback = typeof options === "function" ? options : (options.requestRender ?? (() => {}));
		this.requestForceRenderCallback =
			typeof options === "function" ? undefined : (options.requestForceRender ?? options.requestRender);
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		this.requestRenderCallback();
	}

	setFirstMessageHint(show: boolean): void {
		if (this.showFirstMessageHint === show) return;
		this.showFirstMessageHint = show;
		this.requestRenderCallback();
	}

	/** Selects an animation frame, or `null` for the settled logo. */
	setLogoFrame(frame: number | null, wink = false): void {
		if (this.logoFrame === frame && this.logoWinking === wink) return;
		this.logoFrame = frame;
		this.logoWinking = wink;
		(this.requestForceRenderCallback ?? this.requestRenderCallback)();
	}

	/** Swim in once, wink on arrival and release the animation timer. */
	playLogoIntro(): void {
		if (this.disposed || this.logoIntroPlayed) return;
		this.logoIntroPlayed = true;
		this.introStartedAt = Date.now();
		const endsAt = Date.now() + LOGO_INTRO_TOTAL_MS;
		let frame = 0;
		this.setLogoFrame(frame);
		const advance = (): void => {
			frame = (frame + 1) % WHALE_FRAMES;
			if (Date.now() >= endsAt) {
				this.introStartedAt = null;
				this.logoTimer = setTimeout(() => {
					this.logoTimer = null;
					this.setLogoFrame(null);
				}, LOGO_WINK_MS);
				this.setLogoFrame(null, true);
				return;
			}
			this.setLogoFrame(frame);
			this.logoTimer = setTimeout(advance, Math.min(WHALE_FRAME_MS, endsAt - Date.now()));
		};
		this.logoTimer = setTimeout(advance, WHALE_FRAME_MS);
	}

	/** Ends an in-flight intro early, settling on the static logo. */
	stopLogoIntro(): void {
		if (this.logoTimer === null) return;
		clearTimeout(this.logoTimer);
		this.logoTimer = null;
		this.introStartedAt = null;
		this.setLogoFrame(null);
	}

	/** Drops the intro timer on teardown; unlike `stopLogoIntro`, it repaints nothing. */
	dispose(): void {
		this.disposed = true;
		this.logoWinking = false;
		if (this.logoTimer !== null) {
			clearTimeout(this.logoTimer);
			this.logoTimer = null;
		}
	}

	private buildStrip(innerWidth: number): string[] {
		const elapsed = this.introStartedAt === null ? LOGO_INTRO_TOTAL_MS : Date.now() - this.introStartedAt;
		const progress = easeOutCubic(Math.min(1, elapsed / LOGO_INTRO_TOTAL_MS));
		const center = Math.floor((innerWidth - BRAND_COLUMNS) / 2);
		const offset = Math.round((center + BRAND_COLUMNS) * progress) - BRAND_COLUMNS;
		const padding = " ".repeat(Math.max(0, offset));
		return abyssBanner(theme.getColorMode(), this.logoFrame, this.logoWinking).map((row) =>
			offset < 0 ? sliceByColumn(row, -offset, innerWidth) : padding + row,
		);
	}

	/** Component compatibility hook; rendering is cheap and uncached. */
	invalidate(): void {}

	render(width: number): string[] {
		if (!this.visible) return [];

		const safeWidth = Math.max(1, Math.floor(width));
		const innerWidth = Math.max(8, safeWidth - 4);
		const info = this.getInfo();
		const muted = (text: string) => theme.fg("muted", text);
		const brand = (text: string) => theme.fg("accent", text);

		const available = innerWidth - WELCOME_MARK_MIN_TEXT_WIDTH - WELCOME_MARK_GAP;
		const markColumns =
			available >= WHALE_COLUMNS ? WHALE_COLUMNS : available >= MEDIUM_COLUMNS ? MEDIUM_COLUMNS : SMALL_COLUMNS;
		const stripFits = canRenderColor() && innerWidth >= STRIP_MIN_INNER;
		const beside = !stripFits && available >= markColumns;
		const headerWidth = beside ? innerWidth - markColumns - WELCOME_MARK_GAP : innerWidth;
		const header: string[] = stripFits ? [] : [theme.bold(brand("ABYSS")), ""];

		const welcomeTips = info.abyssShortcuts
			? [
					{ command: "/sudoprompt", description: "시스템 프롬프트 편집 · replace/append 모드 전환" },
					{ command: "/persistent", description: "지속 수행 모드 전환 (24시간 예산 · 자동 리마인더)" },
					{ command: "/connect", description: "공급자 연결 · API 키 · 로컬/커스텀 엔드포인트" },
					{ command: "/hotkeys", description: "작업 중 지시, 메시지 예약, 편집 단축키 보기" },
					{ command: "/help", description: "자동완성과 권한 설정 방법 보기" },
				]
			: info.ultracodeAvailable
				? [...WELCOME_TIPS, ULTRACODE_TIP]
				: WELCOME_TIPS;
		const { frameRow, top, bottom, framedTips } = welcomeFrame(
			info,
			safeWidth,
			innerWidth,
			headerWidth,
			header,
			this.showFirstMessageHint,
			paintAbyssBorder,
			welcomeTips,
			true,
		);
		let lines: string[];
		if (stripFits) {
			// Wide terminals: the swim-in strip sits above the framed info box.
			const framedHeader = header.map(frameRow);
			lines = [...this.buildStrip(innerWidth), "", top, ...framedHeader, ...framedTips, bottom, ""];
		} else {
			let rows = header;
			if (beside) {
				const mark = whale(
					markColumns,
					canRenderColor() ? theme.getColorMode() : "plain",
					this.logoFrame,
					this.logoWinking,
				);
				rows = alignMarkWithBody(mark, header, { gap: WELCOME_MARK_GAP, markColumns });
			}
			const framed = rows.map(frameRow);
			lines = [top, ...framed, ...framedTips, bottom, ""];
		}
		if (this.showFirstMessageHint) {
			lines.push(muted(FIRST_SESSION_HINT), "");
		}
		// Pi's main renderer rejects over-wide lines. The old TranscriptView ran
		// the same clamp after composing this block; keep the guard local because
		// StepWelcome is mounted directly in InteractiveMode's document container.
		return lines.map((line) => (visibleWidth(line) > safeWidth ? truncateToWidth(line, safeWidth) : line));
	}
}
