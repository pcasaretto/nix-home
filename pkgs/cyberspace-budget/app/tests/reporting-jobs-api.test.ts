import { describe, expect, it } from 'vitest';
// @ts-ignore Node built-ins available at runtime
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-ignore
import { tmpdir } from 'node:os';
// @ts-ignore
import { join } from 'node:path';
import { createApiServer } from '../src/server.js';
import { AgentJobStore } from '../src/agent-jobs.js';

const toolReply={choices:[{message:{tool_calls:[{type:'function',id:'tool-1',function:{name:'query_budget_report',arguments:JSON.stringify({startDate:'2026-01-01',endDate:'2026-01-31',groupBy:'category'})}}]}}]};
const answerReply={choices:[{message:{content:'You spent 0 in the requested period.'}}]};

describe('durable reporting job API',()=>{
 it('marks recovered started work interrupted without rerunning it',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'report-jobs-restart-')),dbPath=join(dir,'db.sqlite'),jobs=new AgentJobStore(`${dbPath}.agent-jobs.sqlite`);
  jobs.append({commandId:'queued',jobId:'interrupted-job',expectedRevision:0,type:'queued',payload:{conversationId:'c',questionId:'q',answerId:null,proposalId:null,sourceLedgerRevision:0,question:'report',context:[],kind:'reporting'}});jobs.append({commandId:'started',jobId:'interrupted-job',expectedRevision:1,type:'started',payload:{}});jobs.close();
  const api=createApiServer({dbPath,token:'private-token'});await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  try{const result=await fetch(`http://127.0.0.1:${(api.address() as any).port}/api/agent-jobs/interrupted-job`,{headers:{Authorization:'Bearer private-token'}}).then(r=>r.json());expect(result.job.status).toBe('failed');expect(result.events.at(-1).payload.code).toBe('interrupted');}finally{await new Promise<void>(r=>api.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
 });
 it('queues, completes asynchronously, returns the saved result after restart, and never changes the ledger',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'report-jobs-')),dbPath=join(dir,'db.sqlite'),token='private-token';let calls=0;
  let api=createApiServer({dbPath,token,reporting:{enabled:true,endpoint:'http://127.0.0.1/v1/chat/completions',model:'test',apiKey:'test-secret'},reportingFetch:async()=>{calls++;return new Response(JSON.stringify(calls===1?toolReply:answerReply),{status:200,headers:{'content-type':'application/json'}});}});
  await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${(api.address() as any).port}`,auth={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
  try{
   expect((await fetch(base+'/api/agent-jobs')).status).toBe(401);
   const body={commandId:'create-1',jobId:'job-1',question:'How much was spent?',context:[]};
   const created=await fetch(base+'/api/agent-jobs/reporting',{method:'POST',headers:auth,body:JSON.stringify(body)});expect(created.status).toBe(202);
   expect(await created.json()).toEqual({jobId:'job-1'});
   for(let i=0;i<100;i++){const read=await fetch(base+'/api/agent-jobs/job-1',{headers:auth}).then(r=>r.json());if(read.job.status==='completed')break;await new Promise(r=>setTimeout(r,10));}
   const saved=await fetch(base+'/api/agent-jobs/job-1',{headers:auth}).then(r=>r.json());expect(saved.job.status).toBe('completed');expect(saved.events.at(-1).payload.answer).toContain('spent 0');expect(JSON.stringify(saved)).not.toContain('test-secret');
   expect((await fetch(base+'/api/unified/events',{headers:auth}).then(r=>r.json())).cursor).toBe(0);
   expect((await fetch(base+'/api/agent-jobs/reporting',{method:'POST',headers:auth,body:JSON.stringify(body)})).status).toBe(202);expect(calls).toBe(2);
   await new Promise<void>(r=>api.close(()=>r()));api=createApiServer({dbPath,token});await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
   const resumed=await fetch(`http://127.0.0.1:${(api.address() as any).port}/api/agent-jobs`,{headers:auth}).then(r=>r.json());expect(resumed.jobs[0].status).toBe('completed');expect(calls).toBe(2);
   const store=new AgentJobStore(`${dbPath}.agent-jobs.sqlite`);expect(JSON.stringify(store.events('job-1'))).not.toContain('private-token');store.close();
  }finally{await new Promise<void>(r=>api.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
 });
 it('records provider failure and disabled configuration without an external request',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'report-jobs-fail-')),dbPath=join(dir,'db.sqlite'),token='private-token';let calls=0;
  let api=createApiServer({dbPath,token,reporting:{enabled:true,endpoint:'http://127.0.0.1/v1/chat/completions',model:'test',apiKey:'secret'},reportingFetch:async()=>{calls++;throw Error('network unavailable');}});await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${(api.address() as any).port}`,auth={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
  try{for(const id of ['failure','off']){if(id==='off'){await new Promise<void>(r=>api.close(()=>r()));api=createApiServer({dbPath:join(dir,'other.sqlite'),token,reporting:{enabled:false}});await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));}const b=`http://127.0.0.1:${(api.address() as any).port}`,response=await fetch(b+'/api/agent-jobs/reporting',{method:'POST',headers:auth,body:JSON.stringify({commandId:`c-${id}`,jobId:`j-${id}`,question:'Report?',context:[]})});expect(response.status).toBe(202);let result:any;for(let i=0;i<100;i++){result=await fetch(`${b}/api/agent-jobs/j-${id}`,{headers:auth}).then(r=>r.json());if(result.job.status==='failed')break;await new Promise(r=>setTimeout(r,10));}expect(result.events.at(-1).payload.code).toBe(id==='off'?'not-configured':'provider-failed');}expect(calls).toBe(1);}finally{await new Promise<void>(r=>api.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
 });
});
