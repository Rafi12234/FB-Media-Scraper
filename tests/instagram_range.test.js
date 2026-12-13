const test=require("node:test");
const assert=require("node:assert/strict");
const {rangeTracker}=require("../instagram.js");
test("50–130 extracts only 81 selected URLs and stops counting at 130",()=>{
  const t=rangeTracker(50,130),calls=[];
  for(let i=1;i<=200;i++)t.observe("p/"+i,()=>{calls.push(i);return {url:"image-"+i,score:1};});
  assert.equal(t.count,130);assert.equal(t.complete,true);assert.equal(t.items().length,81);
  assert.deepEqual(calls,Array.from({length:81},(_,i)=>50+i));
  assert.deepEqual(t.items()[0],{index:50,url:"image-50"});assert.deepEqual(t.items().at(-1),{index:130,url:"image-130"});
});
test("duplicate tiles and delayed image loading preserve ordinal numbers",()=>{
  const t=rangeTracker(2,3);
  t.observe("first",()=>{throw Error("skipped tile extracted");});
  t.observe("second",()=>null);t.observe("third",()=>({url:"low",score:10}));
  assert.equal(t.limitReached,true);assert.equal(t.complete,false);
  t.observe("second",()=>({url:"second",score:20}));t.observe("third",()=>({url:"high",score:30}));
  t.observe("fourth",()=>{throw Error("past upper bound");});
  assert.equal(t.complete,true);assert.deepEqual(t.items(),[{index:2,url:"second"},{index:3,url:"high"}]);
});
test("open upper bound allows 300-image batches and a remainder",()=>{
  const t=rangeTracker(2,0);for(let i=1;i<=650;i++)t.observe("p/"+i,()=>({url:"img-"+i,score:1}));
  assert.equal(t.limitReached,false);assert.equal(t.items().length,649);
  const batches=[];for(let i=0;i<t.items().length;i+=300)batches.push(t.items().slice(i,i+300));
  assert.deepEqual(batches.map(b=>b.length),[300,300,49]);
});
