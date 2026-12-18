// Run in a fresh, patched Orca source tree with Electron Vite output.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const asar = require("@electron/asar");
const ts = require(process.env.ABYSS_TYPESCRIPT || "typescript");
const root = path.resolve("stage");
const archive = "Orca.app/Contents/Resources/app.asar";
const read = (file) => fs.readFileSync(file, "utf8");

async function pack() {
	// Published apps prune some unpacked modules after creating the archive.
	// Copy exactly the shipped unpacked tree and extract only packed entries.
	fs.cpSync(archive + ".unpacked", root, {recursive:true});
	for (const item of asar.listPackage(archive)) {
		const name = item.slice(1);
		const file = path.resolve(root, name);
		assert(file.startsWith(root + path.sep));
		const entry = asar.statFile(archive, name, false);
		assert(!entry.link);
		if (entry.files || entry.unpacked) continue;
		fs.mkdirSync(path.dirname(file), {recursive:true});
		fs.writeFileSync(file, asar.extractFile(archive, name), {mode:entry.executable ? 0o755 : 0o644});
	}
	for (const dir of ["renderer", "preload", "main/chunks"]) {
		fs.rmSync(path.join(root,"out",dir), {recursive:true});
	}
	for (const dir of ["renderer","preload","main"]) {
		fs.cpSync("out/"+dir,path.join(root,"out",dir),{recursive:true});
	}
	for (const [,name] of read(path.join(__dirname,"abyss.patch")).matchAll(/^\+\+\+ b\/src\/(shared\/[\w/-]+)\.ts$/gm)) {
		const file = path.join(root,"out",name+".js");
		if (!fs.existsSync(file)) continue;
		const result = ts.transpileModule(read("src/"+name+".ts"), {
			compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true},
			reportDiagnostics:true,
		});
		assert.equal(result.diagnostics.length,0);
		fs.writeFileSync(file,result.outputText);
	}
	assert(read(path.join(root,"out/shared/agent-launch/catalog/tui-agent-config.js")).includes("abyss -i"));
	const contains = (dir, prefix, text) => fs.readdirSync(dir).some(name=>name.startsWith(prefix) && name.endsWith(".js") && read(path.join(dir,name)).includes(text));
	assert(contains("out/renderer/assets","agent-catalog-","Abyss"));
	assert(contains("out/main/chunks","packed-backend-","ABYSS_HOME"));
	const patterns = read("config/electron-builder.config.cjs").split("asarUnpack: [")[1].split("\n  ]")[0];
	const globs = Array.from(patterns.matchAll(/^    '([^']+)'/gm), m=>m[1]);
	assert(globs.includes("out/renderer/**"));
	const dest = path.resolve("new.asar");
	await asar.createPackageWithOptions(root,dest,{unpack:root+"/{"+globs.join(",")+"}",dot:true});
	for(const file of ["out/renderer/index.html","out/cli/index.js","out/main/daemon-entry.js","out/package.json"]) assert(fs.existsSync(dest+".unpacked/"+file));
	const hash = createHash("sha256").update(asar.getRawHeader(dest).headerString).digest("hex");
	fs.rmSync(archive+".unpacked",{recursive:true});
	fs.renameSync(dest+".unpacked",archive+".unpacked");
	fs.renameSync(dest,archive);
	execFileSync("/usr/libexec/PlistBuddy",["-c","Set :ElectronAsarIntegrity:Resources/app.asar:hash "+hash,"Orca.app/Contents/Info.plist"]);
}
pack().catch(error=>{console.error(error); process.exitCode=1;});
