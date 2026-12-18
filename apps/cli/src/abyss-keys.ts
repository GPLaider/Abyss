import { randomUUID } from "node:crypto";
import {
	closeSync,
	constants,
	existsSync,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { services } from "./abyss-presets.ts";
import { abyssHome, profiles } from "./abyss-profiles.ts";
export function keyPath(home: string, id: string) {
	if (!services.has(id)) throw new Error("알 수 없는 공급자입니다.");
	return join(home, "keys", `${id}.key`);
}
export function gatewayPath() {
	return join(homedir(), ".config", "opencode", "opengateway.key");
}
export function privateKey(path: string) {
	const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const info = fstatSync(fd);
		if (!info.isFile() || info.uid !== process.getuid?.() || info.mode & 0o077 || info.size > 4096)
			throw new Error("API 키 파일의 소유자와 접근 권한을 확인하세요.");
		const key = readFileSync(fd, "utf8").trim();
		if (!/^[!-~]+$/.test(key)) throw new Error("API 키 파일 형식이 올바르지 않습니다.");
		return key;
	} finally {
		closeSync(fd);
	}
}
export function savePrivate(path: string, text: string) {
	const temp = `${path}.${randomUUID()}`;
	const fd = openSync(temp, "wx", 0o600);
	try {
		try {
			writeFileSync(fd, text);
		} finally {
			closeSync(fd);
		}
		renameSync(temp, path);
	} catch (error) {
		if (existsSync(temp)) unlinkSync(temp);
		throw error;
	}
}

export function saveQuickKey(id: string, raw: string, home = abyssHome()) {
	const file = keyPath(home, id);
	const key = raw.trim();
	if (!/^[!-~]{1,4096}$/.test(key)) throw new Error("API 키 형식을 확인하세요.");
	if (profiles(home).reserved.has(id)) throw new Error("providers.json에서 관리 중인 공급자입니다.");
	const dir = join(home, "keys");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const info = lstatSync(dir);
	if (!info.isDirectory() || info.uid !== process.getuid?.() || info.mode & 0o077)
		throw new Error("키 폴더의 소유자와 접근 권한을 확인하세요.");
	savePrivate(file, key);
}
