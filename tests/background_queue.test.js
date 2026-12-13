const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const source=fs.readFileSync(path.join(__dirname,"../background.js"),"utf8");
test("Facebook resolution checkpoints cursor and resumes only remaining selected items",async()=>{
 const code=source.slice(source.indexOf("async function resolvePersistedSession"),source.indexOf("function kickResolution"));
 const session={sessionId:"fb",candidates:[{index:50,url:"old"},{index:51,url:"new"}],resolveCursor:1,resolvePending:true,batchTotal:1,batches:new Map([[1,[{index:50,url:"resolved-old"}]]]),batchCandidates:new Map(),autoAfterResolve:true};
 const calls=[],snapshots=[];const deps={resetEpoch:"e",isCurrentEpoch:e=>e==="e",imageResolveSessions:new Map([["fb",session]]),IMAGE_BATCH_SIZE:300,sendProgress:()=>{},resolveImageInTab:async u=>{calls.push(u);return "resolved-"+u;},saveSessions:async()=>{snapshots.push(session.resolveCursor);},queueInstagramBatches:async()=>{calls.push("queued");}};
 const run=new Function(...Object.keys(deps),code+"\nreturn resolvePersistedSession;")(...Object.values(deps));
 await run(session);assert.deepEqual(calls,["new","queued"]);assert.equal(session.resolveCursor,2);assert.equal(session.resolvePending,false);assert.equal(session.autoPending,true);assert.deepEqual(session.batches.get(1).map(x=>x.index),[50,51]);assert.deepEqual(snapshots,[2,2]);
});
