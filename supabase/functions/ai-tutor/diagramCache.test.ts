import test from 'node:test';
import assert from 'node:assert/strict';
import {diagramIdentity,persistentDiagram,type Asset,type DiagramStore} from './diagramCache.ts';

test('diagram identity ignores command wording and marks but retains academic distinctions',()=>{
  const identity=(text:string)=>diagramIdentity(text)?.key;
  const animal=identity('Draw and explain animal cell.');
  assert.ok(animal);
  for(const text of ['DRAW ANIMAL CELL.','Draw the structure of an animal cell.',
    'Draw and explain animal cell for 5 marks.','Explain animal cell with a neat labelled diagram for 10 marks.']){
    assert.equal(identity(text),animal);
  }
  for(const [a,b] of [['animal cell','plant cell'],['human heart internal structure','human heart external structure'],
    ['AC motor','DC motor'],['labelled motor','unlabelled motor'],['motor in Hindi','motor in English'],
    ['8086 architecture','8085 architecture'],['a 12V motor','a 24V motor'],['a leaf','a leaf cross section']]){
    assert.notEqual(identity('Draw '+a),identity('Draw '+b));
  }
  assert.equal(identity('Explain animal cell'),undefined);
});

function memory(){
  const rows=new Map<string,Asset[]>(),files=new Map<string,Uint8Array>();
  const store:DiagramStore={
    async claim(key){return rows.get(key)||[]},
    async finish(key,_,assets){if(assets.length)rows.set(key,assets);else rows.delete(key)},
    async put(path,file){files.set(path,file.bytes);return true},
    async read(path){return files.get(path)||null}
  };
  return {store,rows,files};
}
test('unverified metadata never becomes a shared hit, retries exclude identical bytes',async()=>{
  const {store,rows}=memory();
  const opts={store,question:'Draw a leaf',owner:'owner',answer:'',log:()=>{},
    produce:async()=>({bytes:new Uint8Array([1,2]),verified:false,meta:null,mime:'image/png' as const})};
  const asset=await persistentDiagram(opts);
  assert.ok(asset?.imagePath.startsWith('owner/'));
  assert.equal(rows.size,0);
  assert.equal(await persistentDiagram({...opts,previous:asset!}),null);
});
test('expired or corrupt assets force refresh and failed producers release their lease',async()=>{
  const {store,rows,files}=memory();
  const opts={store,question:'Draw a leaf',owner:'owner',answer:'',log:()=>{},
    produce:async()=>({bytes:new Uint8Array([1]),verified:true,meta:null,mime:'image/png' as const})};
  const asset=await persistentDiagram(opts);
  assert.ok(asset);
  const row=[...rows.values()][0][0];
  row.expiresAt=1;
  let refreshes=0;
  const produce=async(refresh:boolean)=>{assert.equal(refresh,true);refreshes++;return opts.produce()};
  await persistentDiagram({...opts,produce});
  files.set(asset.imagePath,new Uint8Array([3]));
  await persistentDiagram({...opts,produce});
  assert.equal(refreshes,2);
  await assert.rejects(persistentDiagram({...opts,question:'Draw a star',produce:async()=>{throw Error('timeout')}}));
  assert.equal(rows.size,1);
});
test('bounded waiting never starts a second retrieval on timeout',async()=>{
  const {store}=memory();let calls=0;
  store.claim=async()=>null;
  await assert.rejects(persistentDiagram({store,question:'Draw a motor',owner:'owner',answer:'',log:()=>{},
    waitMs:0,produce:async()=>{calls++;return null}}),/diagram_wait_timeout/);
  assert.equal(calls,0);
});
