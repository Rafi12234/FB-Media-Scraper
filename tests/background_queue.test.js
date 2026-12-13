const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const source=fs.readFileSync(path.join(__dirname,"../background.js"),"utf8");
test("Facebook resolution checkpoints cursor and resumes only remaining selected items",async()=>{
 const code=source.slice(source.indexOf("async function resolvePersistedSession"),source.indexOf("function kickResolution"));
 const session={sessionId:"fb",candidates:[{index:50,url:"old"},{index:51,url:"new"}],resolveCursor:1,resolvePending:true,batchTotal:1,batches:new Map([[1,[{index:50,url:"resolved-old"}]]]),batchCandidates:new Map(),autoAfterResolve:true};
 const calls=[],snapshots=[];const deps={resetEpoch:"e",isCurrentEpoch:e=>e==="e",imageResolveSessions:new Map([["fb",session]]),IMAGE_BATCH_SIZE:300,sendProgress:()=>{},resolveImageInTab:async u=>{calls.push(u);return "resolved-"+u;},saveSessions:async()=>{snapshots.push(session.resolveCursor);},queueInstagramBatches:async()=>{calls.push("queued");}};
 const run=new Function(...Object.keys(deps),code+"\nreturn resolvePersistedSession;")(...Object.values(deps));
 await run(session);assert.deepEqual(calls,["new","queued"]);assert.equal(session.resolveCursor,2);assert.equal(session.resolvePending,false);assert.equal(session.autoPending,true);assert.deepEqual(session.batches.get(1).map(x=>x.index),[50,51]);assert.deepEqual(snapshots,[2,2]);
});

test("restored queue skips completed batches and runs without a browser tab",async()=>{
 const code=source.slice(source.indexOf("const IG_ALARM="),source.indexOf("const IG_LEASE_PREFIX"));
 const session={sessionId:"fb",autoPending:true,manualBatch:0,batches:new Map([[1,[{}]],[2,[{}]]]),downloadedBatches:new Set([1])};
 const calls=[],deps={chrome:{alarms:{get:async()=>({}),create:async()=>{},clear:async()=>{},onAlarm:{addListener:()=>{}}},runtime:{onStartup:{addListener:()=>{}},onInstalled:{addListener:()=>{}}}},resetting:false,imageResolveSessions:new Map([["fb",session]]),sessionsReady:Promise.resolve(),activeBatchDownloads:new Set(),saveSessions:async()=>{},duringWorkerTask:fn=>fn(),runImageBatch:async(s,i)=>{calls.push(i);s.downloadedBatches.add(i);return{ok:true};},sendProgress:()=>{},kickResolution:()=>{},downloadInProgress:false,lastJobProgress:null,resetEpoch:"e"};
 const api=new Function(...Object.keys(deps),"let autoDownloadQueue=Promise.resolve();\n"+code+"\nreturn {restoreInstagramQueue,wait:()=>autoDownloadQueue};")(...Object.values(deps));
 await api.restoreInstagramQueue();await api.wait();assert.deepEqual(calls,[2]);assert.equal(session.autoPending,false);assert.equal(session.downloadedBatches.size,2);
});
