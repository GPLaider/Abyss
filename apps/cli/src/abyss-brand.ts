import { LARGE, MEDIUM, SMALL } from "./abyss-whale.ts";

export const WHALE_COLUMNS = LARGE[0]!.length;
export const WHALE_ROWS = LARGE.length / 2;
export const MEDIUM_COLUMNS = MEDIUM[0]!.length;
export const SMALL_COLUMNS = SMALL[0]!.length;
export const WHALE_FRAME_MS = 140;
export const WHALE_FRAMES = 8;
export const ABYSS_INK = "#318BFF";

type Mode = "truecolor" | "256color" | "plain";
// Keep the shadow, body and rim light distinct even on the coarser xterm cube.
const rgb = [
	0, 0x071949, 0x0d2b87, 0x103fba, 0x1053df, 0x146aff, 0x2186ff, 0x2ca2ff, 0x36bcff, 0x50d5ff, 0x99edff, 0x5397d4,
	0x79b9ee, 0x99d7ff, 0xbdecff, 0xf1fcff,
];
const xterm = [0, 17, 18, 19, 26, 27, 33, 39, 45, 81, 123, 68, 110, 117, 159, 195];

function color(mode: Mode, index: number, background = false): string {
	const channel = background ? 48 : 38;
	if (mode === "256color") return `\x1b[${channel};5;${xterm[index]}m`;
	const value = rgb[index]!;
	return `\x1b[${channel};2;${value >> 16};${(value >> 8) & 255};${value & 255}m`;
}

// Each terminal cell carries two square pixels. Reset only the channels we set.
function cell(mode: Mode, top: number, bottom: number): string {
	if (!top && !bottom) return " ";
	if (mode === "plain") {
		if (!top) return "▄";
		if (!bottom) return "▀";
		const tone = (top + bottom) / 2;
		return tone < 4 ? "█" : tone < 7 ? "▓" : tone < 11 ? "▒" : "░";
	}
	if (!top) return `${color(mode, bottom)}\x1b[4m▄\x1b[24;39m`;
	if (!bottom) return `${color(mode, top)}▀\x1b[39m`;
	if (top === bottom) return `${color(mode, top, true) + color(mode, top)}█\x1b[39;49m`;
	return `${color(mode, top, true) + color(mode, bottom)}\x1b[4m▄\x1b[24;39;49m`;
}

function draw(pixels: readonly string[], mode: Mode, frame: number | null, wink: boolean): string[] {
	const big = pixels === LARGE;
	const eye = big ? 29 : 19;
	const eyeRow = big ? 3 : 2;
	// Sweep a glint over the dorsal highlight, keeping the silhouette still.
	const shine =
		frame === null ? -10 : Math.round((((frame % WHALE_FRAMES) + 1) * pixels[0]!.length) / (WHALE_FRAMES + 1));
	const rows: string[] = [];
	for (let y = 0; y < pixels.length; y += 2) {
		let line = "";
		const top = pixels[y]!;
		const bottom = pixels[y + 1]!;
		for (let x = 0; x < top.length; x++) {
			const pixel = (digit: string) => {
				const value = Number.parseInt(digit, 16) || 0;
				return y < pixels.length / 2 && Math.abs(shine - x) < 2 && value >= 5 && value <= 10
					? Math.min(10, value + 2)
					: value;
			};
			if (wink && big && y === 8 && Math.abs(x - eye) <= 1) {
				line += cell(mode, 5, 5);
			} else if (y === eyeRow * 2 && Math.abs(x - eye) <= 1 && pixels !== SMALL) {
				if (mode === "plain") line += x === eye ? (wink ? "─" : "●") : " ";
				else if (wink) line += cell(mode, 5, 1);
				else if (x === eye) line += `${color(mode, 15) + color(mode, 1, true)}•\x1b[39;49m`;
				else line += cell(mode, pixel(top[x]!), pixel(bottom[x]!));
			} else line += cell(mode, pixel(top[x]!), pixel(bottom[x]!));
		}
		rows.push(line.trimEnd());
	}
	return rows;
}

export function whale(width: number, mode: Mode, frame: number | null = null, wink = false): string[] {
	if (width < SMALL_COLUMNS) return [];
	return draw(width >= WHALE_COLUMNS ? LARGE : width >= MEDIUM_COLUMNS ? MEDIUM : SMALL, mode, frame, wink);
}

const word = [
	" ▄██▄   █████▄  ██  ██   ▄████   ▄████",
	"██  ██  ██  ██  ██  ██  ██      ██    ",
	"██████  █████▀   ▀██▀    ▀███▄   ▀███▄",
	"██  ██  ██  ██    ██        ██      ██",
	"██  ██  █████▀    ██    █████▀  █████▀",
];
const gradient = [10, 9, 8, 6, 5];
const gap = "  ";
export const BRAND_COLUMNS = word[0]!.length + gap.length + WHALE_COLUMNS;

export function abyssBanner(mode: Mode, frame: number | null = null, wink = false): string[] {
	const offset = Math.floor((WHALE_ROWS - word.length) / 2);
	return whale(WHALE_COLUMNS, mode, frame, wink).map((row, index) => {
		const i = index - offset;
		const text = word[i];
		const label =
			text === undefined
				? " ".repeat(word[0]!.length)
				: mode === "plain"
					? text
					: text.replace(/█+|▄+|▀+/gu, (run) => {
							const ink = gradient[i]!;
							if (run[0] === "█") return `${color(mode, ink, true) + color(mode, ink) + run}\x1b[39;49m`;
							return `${color(mode, ink) + run}\x1b[39m`;
						});
		return label + gap + row;
	});
}
