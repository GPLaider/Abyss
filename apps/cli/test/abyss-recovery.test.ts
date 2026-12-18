import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime,SessionManager } from "@abyss/coding-agent";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { fileGrant } from "../src/abyss-approval.ts";
import { catalog, quickChoices, refreshCatalog, saveQuickKey } from "../src/abyss-catalog.ts";
import { auxiliaryRequest, revokeFileGrants, createAbyssTurn, savedModel, withNewSession, withSavedSession } from "../src/abyss-runtime.ts";
import { sessionUsage } from "../src/abyss-usage.ts";
import { approvalPreview } from "../src/ui/abyss-chat.ts";
import { formatAbyssStatus } from "../src/ui/abyss-status.ts";

let home:string;
const id="mock/local";
function config(contextWindow=32000) {
 writeFileSync(join(home,"providers.json"),JSON.stringify({profiles:[{id:"mock",enabled:true,api:"openai-completions",baseUrl:"http://127.0.0.1:9999",models:[{id:"local",contextWindow,maxTokens:1024}]}]}));
}
function ok(tokens=100){
 const chunk = {id:"r",model:"local",choices:[{index:0,delta:{role:"assistant",content:"요약 결과"},finish_reason:"stop"}],usage:{prompt_tokens:tokens,completion_tokens:5}};
 return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,{headers:{"Content-Type":"text/event-stream"}});
}
beforeEach(()=>{
 home=realpathSync(mkdtempSync(join(tmpdir(),"abyss-6-")));
 for (const key of ["HOME","USERPROFILE","ABYSS_HOME"]) vi.stubEnv(key,home);
 vi.stubEnv("ABYSS_OPENGATEWAY","0");
 vi.stubGlobal("fetch",vi.fn(async()=>ok()));
 config();
});
afterEach(()=>{
 vi.restoreAllMocks();
 vi.unstubAllEnvs();
 vi.unstubAllGlobals();
 rmSync(home,{recursive:true,force:true});
});

it("uses only root instructions in coding mode, without following a symlink",async()=>{
 const path=join(home,"AGENTS.md");
 writeFileSync(path,"fixture-project-rule");
 for(const mode of ["standalone","agent","chat"] as const){
 const {session}=await createAbyssTurn(SessionManager.inMemory(home),"",catalog(),id,undefined,mode);
 try {expect(session.systemPrompt.includes("fixture-project-rule")).toBe(mode!=="chat");} finally{session.dispose();}
 }
 rmSync(path);
 symlinkSync("providers.json",path);
 const result=await createAbyssTurn(SessionManager.inMemory(home),"",catalog(),id);
 expect(result.services.resourceLoader.getAgentsFiles().agentsFiles).toEqual([]);
 result.session.dispose();
 expect(fetch).not.toHaveBeenCalled();
});

it("groups a transient failure and recovery under one settled turn",async()=>{
 const manager=SessionManager.inMemory(home);
 const {session}=await createAbyssTurn(manager,"",catalog(),id,undefined,"interactive");
 try{
 vi.mocked(fetch).mockResolvedValueOnce(Response.json({error:{message:"service unavailable"}},{status:503}));
 await session.prompt("retry");
 expect(fetch).toHaveBeenCalledTimes(2);
 expect(sessionUsage(manager)).toMatchObject({recordedTurns:1,attempts:2,totalTokens:null, observed:{output:5}});
 } finally{session.dispose();}
});

it("settles cancellation during retry without another dispatch",async()=>{
 const manager=SessionManager.inMemory(home);
 const {session}=await createAbyssTurn(manager,"",catalog(),id,undefined,"interactive");
 try{
 vi.mocked(fetch).mockResolvedValueOnce(Response.json({error:{message:"service unavailable"}},{status:503}));
 session.subscribe(event=>{if(event.type==="auto_retry_start") queueMicrotask(()=>void session.abort());});
 await session.prompt("cancel");
 expect(fetch).toHaveBeenCalledOnce();
 expect(sessionUsage(manager)).toMatchObject({recordedTurns:1,attempts:1,totalTokens:null});
 } finally{session.dispose();}
});

it("accounts for compaction independently and restores the selected model before another answer",async()=>{
 const manager=SessionManager.inMemory(home);
 const old=await createAbyssTurn(manager,"old",catalog());
 await old.session.prompt("old");
 old.finish();
 old.session.dispose();
 config(16000);
 const standalone=await createAbyssTurn(manager,"",catalog(),id);
 expect(savedModel(manager,catalog())).toBe(id);
 standalone.session.dispose();
 const {session,services}=await createAbyssTurn(manager,"",catalog(),id,undefined,"interactive");
 try{
 expect(services.settingsManager.getCompactionEnabled()).toBe(true);
 expect(savedModel(manager,catalog())).toBe(id);
 for(let i=0;i<5;i++) await session.prompt("abc ".repeat(1300));
 await session.compact();
 const summary=sessionUsage(manager);
 expect(summary.recordedTurns).toBe(6);
 expect(summary.auxiliary.compaction.requests).toBeGreaterThan(0);
 expect(summary.auxiliary.compaction.knownTokens).toBeGreaterThan(0);
 expect(manager.getBranch().some(e=>e.type==="compaction")).toBe(true);
 }finally{session.dispose();}
});

it("reuses only the matching auxiliary model and invalidates it on configuration changes",async()=>{
 const create=vi.spyOn(ModelRuntime,"create");
 const manager=SessionManager.inMemory(home);
 const predict=()=>auxiliaryRequest(manager,catalog(),id,"prediction","[]",new AbortController().signal);
 await predict();await predict();
 expect(create).toHaveBeenCalledOnce();
 config(64000);
 await predict();
 expect(create).toHaveBeenCalledTimes(2);
 expect(sessionUsage(manager).auxiliary.prediction.requests).toBe(3);
});

it("refreshes only allowlisted preset IDs, keeping the previous snapshot after a failed refresh",async()=>{
	saveQuickKey("deepseek", "fixture");
	expect(quickChoices()[0]!.models).toHaveLength(4);
 expect(fetch).not.toHaveBeenCalled();
 vi.mocked(fetch).mockResolvedValueOnce(Response.json({data:[{id:"deepseek-flash"},{id:"other"}]}));
 await refreshCatalog("deepseek");
 expect(quickChoices()[0]!.models).toEqual(["deepseek/deepseek-flash"]);
 vi.mocked(fetch).mockResolvedValueOnce(new Response("",{status:503}));
 await expect(refreshCatalog("deepseek")).rejects.toThrow("이전 목록");
 expect(quickChoices()[0]!.models).toEqual(["deepseek/deepseek-flash"]);
});

it("keeps the initial session lock without a directory scan",async()=>{
 const list=vi.spyOn(SessionManager,"list");
 const id=await withNewSession(home,async manager=>{
 expect(list).not.toHaveBeenCalled();
 const id=manager.getSessionId();
 await expect(withSavedSession(home,id,async()=>true)).rejects.toMatchObject({code:"ELOCKED"});
 return id;
 });
 expect(await withSavedSession(home,id,async m=>m.getSessionId())).toBe(id);
});

it("limits repeat approvals to identical file operations and bounds Korean previews",()=>{
 writeFileSync(join(home,"file"),"");
 const args={path:"file",content:"가".repeat(30000)};
 const digest=fileGrant(home,"write",args);
 expect(digest).toBeTruthy();
 expect(fileGrant(home,"write",{...args,content:"다름"})).not.toBe(digest);
 expect(fileGrant(home,"bash",args)).toBeUndefined();
 expect(fileGrant(home,"write",{...args,path:"../file"})).toBeUndefined();
 expect(approvalPreview("write",args)).toContain("생략");
 expect(approvalPreview("write",args).length).toBeLessThan(250);
 expect(approvalPreview("edit",{path:"file",edits:[{oldText:"전",newText:"후"}]})).toContain("− 전\n+ 후");
 expect(formatAbyssStatus({phase:"thinking",tool:undefined,elapsedSeconds:1,outputTokens:2,inputTokens:5})).toContain("추론 중");
});

it("automatically compacts at the window threshold and continues the session",async()=>{
 config(16000);
 const manager=SessionManager.inMemory(home);
 const {session}=await createAbyssTurn(manager,"",catalog(),id,undefined,"interactive");
 const reasons:string[]=[];
 session.subscribe(e=>{if(e.type==="compaction_start") reasons.push(e.reason);});
 try {
 for(let i=0;i<4;i++) await session.prompt("abc ".repeat(1500));
 vi.mocked(fetch).mockResolvedValueOnce(ok(15600));
 await session.prompt("near limit");
 await session.prompt("continue");
 expect(reasons).toContain("threshold");
 expect(sessionUsage(manager)).toMatchObject({recordedTurns:6,auxiliary:{compaction:{requests:1}}});
 expect(session.messages.at(-1)).toMatchObject({role:"assistant",stopReason:"stop"});
 }finally{session.dispose();}
});

it("revokes repeated approvals on reset, argument changes and timeout",async()=>{
 writeFileSync(join(home,"file"),"initial");
 const approve=vi.fn(async()=>"repeat" as const);
 const {session}=await createAbyssTurn(SessionManager.inMemory(home),"",catalog(),id,undefined,"interactive",approve);
 let index=0;
 const write=async(content:string)=>{
 const tool={index:0,id:`call-${index++}`,type:"function",function:{name:"write",arguments:JSON.stringify({path:"file",content})}};
 const chunk={id:"r",model:"local",choices:[{index:0,delta:{role:"assistant",tool_calls:[tool]},finish_reason:"tool_calls"}]};
 vi.mocked(fetch).mockResolvedValueOnce(new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,{headers:{"Content-Type":"text/event-stream"}}));
 await session.prompt("test");
 };
 try{
 await write("one");
 await write("one");
 expect(approve).toHaveBeenCalledOnce();
 await write("two");
 expect(approve).toHaveBeenCalledTimes(2);
 revokeFileGrants(session);
 await write("two");
 expect(approve).toHaveBeenCalledTimes(3);
  const future=Date.now()+601000;
  vi.spyOn(Date,"now").mockReturnValue(future);
  await write("two");
  expect(approve).toHaveBeenCalledTimes(4);
  }finally{session.dispose();}
});

it("loads workspace-local .agents/skills in agent mode while isolating global skills and chat mode", async () => {
	const workspace = join(home, "workspace");
	mkdirSync(join(workspace, ".agents", "skills", "triage-skill"), { recursive: true });
	writeFileSync(
		join(workspace, ".agents", "skills", "triage-skill", "SKILL.md"),
		"---\nname: triage-skill\ndescription: Local workspace triage skill\n---\nAlways check auth boundaries.\n",
	);
	mkdirSync(join(home, ".agents", "skills", "global-skill"), { recursive: true });
	writeFileSync(
		join(home, ".agents", "skills", "global-skill", "SKILL.md"),
		"---\nname: global-skill\ndescription: Global skill outside workspace\n---\nShould not load.\n",
	);
	const agentTurn = await createAbyssTurn(SessionManager.inMemory(workspace), "", catalog(), id, undefined, "interactive");
	try {
		expect(agentTurn.session.systemPrompt).toContain("triage-skill");
		expect(agentTurn.session.systemPrompt).toContain("Local workspace triage skill");
		expect(agentTurn.session.systemPrompt).not.toContain("global-skill");
	} finally {
		agentTurn.session.dispose();
	}
	const chatTurn = await createAbyssTurn(SessionManager.inMemory(workspace), "", catalog(), id, undefined, "chat");
	try {
		expect(chatTurn.session.systemPrompt).not.toContain("triage-skill");
	} finally {
		chatTurn.session.dispose();
	}
});
