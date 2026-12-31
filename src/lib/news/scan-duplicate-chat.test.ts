// guards: an automatic duplicate check must not charge or use a different model from the editor's scan pick.
import {it} from 'node:test';
import assert from 'node:assert/strict';
import {scanDuplicateChat} from './scan-duplicate-chat.ts';
import {dupCheckTimeoutMs} from './dup-check.ts';
it('automatic duplicate checks keep the scan model and effort',async()=>{
 const seen: unknown[]=[];
 const chat=scanDuplicateChat({modelChoice:'codex-frontier',reasoningEffort:'medium',newsroomId:4,timeoutMs:90000},async(_s,_u,_n,options)=>{
   seen.push([options?.choice,options?.reasoningEffort,options?.newsroomId]);
   return {ok:true,text:'[]',meta:{model:'stub-sol',provider:'stub',durationMs:0,timedOut:false}};
 });
 const got=await chat('system','pairs',100);
 assert.deepEqual(seen,[['codex-frontier','medium',4]]);
 assert.equal(got.ok && got.model,'stub-sol');
});
it('a model on this machine gets one call at a time, a cloud model does not',async()=>{
 const most=async(modelChoice:string)=>{
  let now=0,peak=0;
  const chat=scanDuplicateChat({modelChoice},async()=>{
   peak=Math.max(peak,++now);await new Promise(done=>setTimeout(done,5));now-=1;
   if(peak===1&&modelChoice==='local-model') throw new Error('a failed call must not block the next one');
   return {ok:true,text:'[]',meta:{model:'m',provider:'stub',durationMs:0,timedOut:false}};
  });
  await Promise.allSettled([1,2,3].map(()=>chat('system','pairs',100)));
  return peak;
 };
 assert.equal(await most('qwen-local'),1);
 assert.equal(await most('local-model'),1);
 assert.equal(await most('codex-frontier'),3);
});
it('a slow local model gets longer, and never more than its own call',()=>{
 assert.equal(dupCheckTimeoutMs('deepseek-flash',2_400_000),90_000);
 assert.equal(dupCheckTimeoutMs('qwen-local',2_400_000),600_000);
 assert.equal(dupCheckTimeoutMs('qwen-local',120_000),120_000);
});
