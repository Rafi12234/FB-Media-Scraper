const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
test("reset while image fetch is pending prevents a late checkpoint and ZIP",async()=>{
 const session={sessionId:"test",imageBaseName:"test",batches:new Map([[1,[{index:50,url:"test.jpg"}]]]),downloadedBatches:new Set(),batchTotal:1};
 let fetched,release,checkpoints=0,zips=0;
 const started=new Promise(r=>fetched=r);
 const box={activeBatchDownloads:new Set(),readSavedImages:async()=>[],countSavedImages:async()=>0,
   fetch:async()=>{fetched();await new Promise(r=>release=r);return {ok:true,blob:async()=>({size:10,type:"image/jpeg"})};},
   saveImageCheckpoint:async()=>{checkpoints++;},createAndDownloadZip:async()=>{zips++;},
   removeSavedImages:async()=>{},saveSessions:async()=>{},sendProgress:()=>{},sleep:async()=>{},
   getExtension:()=>".jpg",buildImageZipName:n=>n+".zip",AbortController,setTimeout,clearTimeout,IMAGE_BATCH_SIZE:300};
 vm.createContext(box);vm.runInContext(fs.readFileSync(path.join(__dirname,"../batch_download.js"),"utf8"),box);
 const pending=box.runImageBatch(session,1);await started;session.canceled=true;release();const result=await pending;
 assert.equal(result.ok,false);assert.equal(checkpoints,0);assert.equal(zips,0);assert.equal(box.activeBatchDownloads.size,0);
});
