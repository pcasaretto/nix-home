import { describe, expect, it } from 'vitest';
// @ts-ignore Node built-ins are available at runtime.
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
// @ts-ignore Node built-ins are available at runtime.
import { tmpdir } from 'node:os';
// @ts-ignore Node built-in.
import { join } from 'node:path';
// @ts-ignore Node 22+ built-in.
import { DatabaseSync } from 'node:sqlite';
import { AgentJobStore } from '../src/agent-jobs.js';
import { SQLiteEventRepository } from '../src/event-repository.js';
import { createApiServer } from '../src/server.js';
import { createBackup, restoreBackup } from '../src/backup.js';

async function fixture(run: (root: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'budget-backup-restore-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
}
const toolReply={choices:[{message:{tool_calls:[{type:'function',id:'tool-1',function:{name:'query_budget_report',arguments:JSON.stringify({startDate:'2026-01-01',endDate:'2026-01-31',groupBy:'category'})}}]}}]};
const answerReply={choices:[{message:{content:'You spent 12.34 in the requested period.'}}]};

describe('online SQLite backup and isolated restore', () => {
  it('restores executable financial/jobs layout and serves original data without replaying work', async () => fixture(async root => {
    const dbPath=join(root,'budget.sqlite'), backupRoot=join(root,'backups'), restored=join(root,'restored'); mkdirSync(restored);
    const repo=new SQLiteEventRepository(dbPath);
    const event={id:'purchase-1',type:'card-purchase',effectiveDate:'2026-01-02',recordedAt:'2026-01-02T12:00:00.000Z',account:'visa',category:'food',amount:1234};
    const receipt=repo.append({operationId:'purchase-op',expectedRevision:0,stream:'unified',events:[{...event,operationId:'purchase-op'}]});
    const id=repo.databaseId; repo.close();
    let seedCalls=0, seedApi=createApiServer({dbPath,token:'private-token',reporting:{enabled:true,endpoint:'http://127.0.0.1/v1/chat/completions',model:'test',apiKey:'test-key'},reportingFetch:async()=>new Response(JSON.stringify(seedCalls++===0?toolReply:{choices:[{message:{content:'Historical report answer.'}}]}),{status:200,headers:{'content-type':'application/json'}})}); await new Promise<void>(r=>seedApi.listen(0,'127.0.0.1',r));
    const seedBase=`http://127.0.0.1:${(seedApi.address() as any).port}`, seedHeaders={Authorization:'Bearer private-token','Content-Type':'application/json'};
    expect((await fetch(`${seedBase}/api/agent-jobs/reporting`,{method:'POST',headers:seedHeaders,body:JSON.stringify({commandId:'historical-command',jobId:'historical-job',question:'What was the original spending question?',context:[]})})).status).toBe(202);
    for(let i=0;i<100;i++){const j=await fetch(`${seedBase}/api/agent-jobs/historical-job`,{headers:seedHeaders}).then(r=>r.json()); if(j.job.status==='completed')break; await new Promise(r=>setTimeout(r,10));}
    const historical=await fetch(`${seedBase}/api/agent-jobs/historical-job`,{headers:seedHeaders}).then(r=>r.json()); expect(historical.job.status).toBe('completed'); expect(historical.events.at(-1).payload.answer).toBe('Historical report answer.');
    const request={account:'visa',cutoff:'2026-01-31',statementLiabilityMinor:1234,includedTransactionIds:['purchase-1'],completeHistory:true};
    const preview=await fetch(`${seedBase}/api/unified/reconciliation/preview`,{method:'POST',headers:seedHeaders,body:JSON.stringify(request)}).then(r=>r.json());
    const evidenceReceipt=await fetch(`${seedBase}/api/unified/reconciliation/approve`,{method:'POST',headers:seedHeaders,body:JSON.stringify({...request,operationId:'reconciliation-1',sourceRevision:1,preview})}); expect(evidenceReceipt.status).toBe(201);
    await new Promise<void>(r=>seedApi.close(()=>r()));
    const db=new DatabaseSync(dbPath); db.exec('PRAGMA journal_mode=WAL');
    const jobs=new AgentJobStore(`${dbPath}.agent-jobs.sqlite`);
    jobs.append({commandId:'old-queue',expectedRevision:0,jobId:'saved-job',type:'queued',payload:{conversationId:'conversation-saved-job',questionId:'question-saved-job',answerId:null,proposalId:null,sourceLedgerRevision:1,question:'How much was spent?',context:[],kind:'reporting'}});
    jobs.append({commandId:'old-start',expectedRevision:1,jobId:'saved-job',type:'started',payload:{}}); jobs.close();
    const backup=await createBackup(dbPath,backupRoot,{quiescent:true}); db.close();
    expect(backup.manifest.components.find((c:any)=>c.kind==='financial')?.revision).toBe(1);
    const result=await restoreBackup(backup.directory,restored);
    expect(result.dbPath).toBe(join(restored,'financial.sqlite'));
    expect(result.files).toContain('financial.sqlite.agent-jobs.sqlite');
    expect(readdirSync(restored).sort()).toEqual(['financial.sqlite','financial.sqlite.agent-jobs.sqlite']);
    expect(join(restored,'financial.sqlite.agent-jobs.sqlite')).toBe(`${result.dbPath}.agent-jobs.sqlite`);
    let providerCalls=0;
    let api=createApiServer({dbPath:result.dbPath,token:'private-token',reporting:{enabled:true,endpoint:'http://127.0.0.1/v1/chat/completions',model:'test',apiKey:'test-key'},reportingFetch:async()=>new Response(JSON.stringify(providerCalls++===0?toolReply:answerReply),{status:200,headers:{'content-type':'application/json'}})});
    const serve=()=>new Promise<void>(r=>api.listen(0,'127.0.0.1',r)); await serve();
    const base=()=>`http://127.0.0.1:${(api.address() as any).port}`, auth={Authorization:'Bearer private-token','Content-Type':'application/json'};
    try {
      const projection=await fetch(`${base()}/api/unified/projection`,{headers:auth}).then(r=>r.json()); expect(projection.expenseTotal).toBe(1234);
      const replay=await fetch(`${base()}/api/unified/events`,{headers:auth}).then(r=>r.json()); expect(replay.events).toHaveLength(1); expect(replay.events[0].id).toBe('purchase-1');
      const reconciliations=await fetch(`${base()}/api/unified/reconciliation`,{headers:auth}).then(r=>r.json()); expect(reconciliations.records).toHaveLength(1); expect(reconciliations.records[0].receipt.operationId).toBe('reconciliation-1'); expect(reconciliations.records[0].evidence.kind).toBe('card-reconciliation');
      const oldJob=await fetch(`${base()}/api/agent-jobs/historical-job`,{headers:auth}).then(r=>r.json()); expect(oldJob.job.status).toBe('completed'); expect(oldJob.events[0].payload.question).toBe('What was the original spending question?'); expect(oldJob.events.at(-1).payload.answer).toBe('Historical report answer.');
      const same= new SQLiteEventRepository(result.dbPath); expect(same.databaseId).toBe(id); expect(same.append({operationId:'purchase-op',expectedRevision:0,stream:'unified',events:[{...event,operationId:'purchase-op'}]})).toEqual(receipt); expect(same.revision).toBe(1); same.close();
      const jobResponse=await fetch(`${base()}/api/agent-jobs/reporting`,{method:'POST',headers:auth,body:JSON.stringify({commandId:'new-job',jobId:'new-job',question:'Summarize food spending',context:[]})}); expect(jobResponse.status).toBe(202);
      for(let i=0;i<100;i++){const j=await fetch(`${base()}/api/agent-jobs/new-job`,{headers:auth}).then(r=>r.json()); if(j.job.status==='completed')break; await new Promise(r=>setTimeout(r,10));}
      const saved=await fetch(`${base()}/api/agent-jobs/new-job`,{headers:auth}).then(r=>r.json()); expect(saved.job.status).toBe('completed'); expect(saved.events[0].payload.question).toBe('Summarize food spending'); expect(saved.events.at(-1).payload.answer).toContain('12.34');
      await new Promise<void>(r=>api.close(()=>r())); api=createApiServer({dbPath:result.dbPath,token:'private-token'}); await serve();
      const recovered=await fetch(`${base()}/api/agent-jobs/saved-job`,{headers:auth}).then(r=>r.json()); expect(recovered.job.status).toBe('failed'); expect(recovered.events.at(-1).payload.code).toBe('interrupted');
      const persisted=await fetch(`${base()}/api/agent-jobs/new-job`,{headers:auth}).then(r=>r.json()); expect(persisted.job.status).toBe('completed'); expect(persisted.events.at(-1).payload.answer).toContain('12.34'); expect(providerCalls).toBe(2);
      expect((await fetch(`${base()}/api/agent-jobs/reporting`,{method:'POST',headers:auth,body:JSON.stringify({commandId:'new-job',jobId:'new-job',question:'Summarize food spending',context:[]})})).status).toBe(202); expect(providerCalls).toBe(2);
    } finally { await new Promise<void>(r=>api.close(()=>r())); }
    const manifest=JSON.parse(readFileSync(join(backup.directory,'manifest.json'),'utf8')); expect(manifest.components.find((c:any)=>c.kind==='financial').revision).toBe(1);
  }));
  it('rejects corruption, symlink targets, duplicate components and nonempty targets', async () => fixture(async root => {
    const dbPath=join(root,'budget.sqlite'), backupRoot=join(root,'backups'), target=join(root,'target'); mkdirSync(target);
    const repo=new SQLiteEventRepository(dbPath); repo.close(); const backup=await createBackup(dbPath,backupRoot,{quiescent:true});
    writeFileSync(join(backup.directory,'financial.sqlite'),'tampered');
    await expect(restoreBackup(backup.directory,target)).rejects.toThrow(/checksum/); expect(readdirSync(target)).toEqual([]);
    rmSync(join(backup.directory,'financial.sqlite'));
    await expect(restoreBackup(backup.directory,target)).rejects.toThrow(); expect(readdirSync(target)).toEqual([]);
    const fresh=await createBackup(dbPath,backupRoot,{quiescent:true});
    const manifestPath=join(fresh.directory,'manifest.json'), manifest=JSON.parse(readFileSync(manifestPath,'utf8')); manifest.components.push({...manifest.components[0]}); writeFileSync(manifestPath,JSON.stringify(manifest));
    await expect(restoreBackup(fresh.directory,target)).rejects.toThrow(/duplicate/); expect(readdirSync(target)).toEqual([]);
    const symlink=join(root,'target-link'); symlinkSync(target,symlink);
    await expect(restoreBackup(fresh.directory,symlink)).rejects.toThrow(/symlink/);
  }));
  it('records absent optional jobs database and keeps backups immutable on retry', async () => fixture(async root => {
    const dbPath=join(root,'budget.sqlite'), destination=join(root,'backups'); const repo=new SQLiteEventRepository(dbPath); repo.close();
    const one=await createBackup(dbPath,destination,{quiescent:true}); const bytes=readFileSync(join(one.directory,'manifest.json'),'utf8');
    const two=await createBackup(dbPath,destination,{quiescent:true});
    expect(one.directory).not.toBe(two.directory); expect(readFileSync(join(one.directory,'manifest.json'),'utf8')).toBe(bytes);
    expect(JSON.parse(bytes).components).toContainEqual(expect.objectContaining({kind:'agent-jobs',status:'missing-optional'}));
  }));
});
