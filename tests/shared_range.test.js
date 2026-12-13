const test=require("node:test"),assert=require("node:assert/strict"),range=require("../image_range.js");
test("Facebook 50–130 retains exactly 81 links, never reads excluded values",()=>{
 const t=range.tracker(50,130),reads=[];
 for(let i=1;i<=300;i++)t.observe("photo:"+i,()=>{reads.push(i);return{url:"photo-"+i};});
 assert.equal(t.count,130);assert.equal(t.limitReached,true);assert.equal(t.selectedCount,81);
 assert.deepEqual(reads,Array.from({length:81},(_,i)=>50+i));assert.equal(t.items()[0].index,50);assert.equal(t.items().at(-1).index,130);
});
test("duplicate photos do not change ordinals; a fresh tracker has no old state",()=>{
 const t=range.tracker(2,3);t.observe("a",()=>{throw Error("excluded");});t.observe("a",()=>{throw Error("duplicate excluded");});
 t.observe("b",()=>({url:"b"}));t.observe("c",()=>({url:"c"}));t.observe("d",()=>{throw Error("past end");});
 assert.deepEqual(t.items(),[{url:"b",index:2},{url:"c",index:3}]);assert.equal(range.tracker(2,3).count,0);
});
