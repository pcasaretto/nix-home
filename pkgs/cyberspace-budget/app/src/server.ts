// @ts-ignore Node 22+ built-ins; no @types/node dependency.
import { createServer } from 'node:http';
// @ts-ignore
import { timingSafeEqual, createHash } from 'node:crypto';
import { SQLiteEventRepository } from './event-repository.js';
import { ImportHistoryStore } from './import-history.js';
import { project, type BudgetEvent } from './domain.js';
import { projectCash, type CashEvent } from './cash-ledger.js';
import { projectUnified, type UnifiedEvent } from './unified-ledger.js';
import { currentBudgetMonth } from './budget-month.js';
import { proposeUnifiedBudget, type UnifiedBudgetProposalRequest } from './unified-budget-proposal.js';
import { buildReport } from './reporting.js';
import { askReport } from './reporting-adapter.js';
import { askBudgetProposal } from './budget-proposal-adapter.js';
import { parseCsvImport, type CsvMapping } from './csv-import.js';
import { parseBankCsv, type BankMapping } from './bank-csv-import.js';
import { previewReconciliation } from './reconciliation.js';
import { previewBankReconciliation } from './bank-reconciliation.js';
import { previewImage } from './vision-adapter.js';
import { extractPdfText, previewPdfText } from './pdf-import.js';
import { AgentJobStore } from './agent-jobs.js';
import { projectCategoryMetadata, resolveLegacyCategories, type CategoryMetadataEvent } from './category-metadata.js';
// @ts-ignore Node global available at runtime.
declare const Buffer: any;
declare const process: any;
const stableJson=(value:any):string=>Array.isArray(value)?`[${value.map(stableJson).join(',')}]`:value&&typeof value==='object'?`{${Object.keys(value).sort().map(k=>`${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`:JSON.stringify(value);

export function createApiServer(options: { dbPath: string; token: string; keylessPreview?: boolean; maxBodyBytes?: number; reporting?: { enabled:boolean; endpoint?:string; model?:string; apiKey?:string }; reportingFetch?: typeof fetch; vision?: { enabled:boolean; endpoint?:string; model?:string; apiKey?:string }; visionFetch?: typeof fetch }) {
  if (!options.token) throw new Error('API_TOKEN must be explicitly configured');
  const repo = new SQLiteEventRepository(options.dbPath);
  let importHistory: ImportHistoryStore | null = null;
  try {
    importHistory = new ImportHistoryStore(`${options.dbPath}.import-history.sqlite`);
  } catch {
    // Imported history is display-only; its unavailable store must not block the live ledger.
  }
  const jobs = new AgentJobStore(`${options.dbPath}.agent-jobs.sqlite`);
  for (const job of jobs.list()) if (job.status === 'started') jobs.append({commandId:`restart-${job.jobId}-${job.revision}`,jobId:job.jobId,expectedRevision:job.revision,type:'failed',payload:{code:'interrupted',message:'Reporting was interrupted; result is unknown. Explicitly create a new job to retry.'}});
  const expected = createHash('sha256').update(options.token).digest();
  const server = createServer(async (req: any, res: any) => {
    const send = (status: number, value: unknown) => { res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store, no-cache, must-revalidate','Pragma':'no-cache','X-Content-Type-Options':'nosniff'}); res.end(JSON.stringify(value)); };
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/health') return send(200, {alive:true});
      if (req.method === 'GET' && url.pathname === '/api/ui-bootstrap') return send(200, {mode: options.keylessPreview ? 'network' : 'token'});
      const bootstrap = req.method === 'GET' && url.pathname === '/api/ui-bootstrap';
      if (url.pathname.startsWith('/api/') && !bootstrap) {
        const supplied = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
        const actual = createHash('sha256').update(supplied).digest();
        if (!timingSafeEqual(expected, actual)) return send(401,{error:'unauthorized'});
        if (options.keylessPreview && ['POST','PUT','PATCH','DELETE'].includes(req.method ?? '') && (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}` && req.headers.origin !== `https://${req.headers.host}`))) return send(403,{error:'origin rejected'});
      }
      if(req.method==='GET'&&url.pathname==='/api/payees'){
        const rawQ=url.searchParams.get('q')??'',rawLimit=url.searchParams.get('limit'),q=rawQ.trim(),limit=rawLimit===null?50:Number(rawLimit);
        if(q.length>500||/[\u0000-\u001f\u007f]/.test(rawQ)||!Number.isSafeInteger(limit)||limit<1||limit>100)return send(400,{error:'invalid payee query'});
        const valid=(name:unknown):name is string=>typeof name==='string'&&name.trim().length>0&&name.length<=500&&!/[\u0000-\u001f\u007f]/.test(name);
        const fold=(name:string)=>name.toLowerCase();
        const native=repo.readStream('unified').flatMap((e:any)=>['income','cash-spend','card-purchase'].includes(e.type)&&valid(e.payee)?[e.payee.trim()]:[]);
        const all=[...native,...(importHistory?.payees(q,limit)??[])].filter((name:string)=>!q||fold(name).includes(fold(q)));
        const unique=new Map<string,string>();for(const name of all){const key=fold(name);if(!unique.has(key))unique.set(key,name);}
        return send(200,{payees:[...unique.values()].sort((a,b)=>a.localeCompare(b,undefined,{sensitivity:'base'})).slice(0,limit)});
      }
      if (url.pathname === '/api/import-history') {
        if(!importHistory)return send(503,{error:'import history unavailable'});
        if(req.method==='POST'){
          if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{error:'application/json required'});
          const chunks:any[]=[];let size=0;for await(const c of req){size+=c.length;if(size>(options.maxBodyBytes??2*1024*1024))return send(413,{error:'request body too large'});chunks.push(c);}
          let b:any;try{b=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(400,{error:'invalid JSON'});}
          const baselines=repo.readStream('unified').filter((e:any)=>e.type==='imported-baseline');
          if(baselines.length!==1||baselines[0].sourceHash!==b?.sourceHash)return send(409,{error:'sourceHash must match the current imported baseline'});
          return send(201,importHistory.append(b));
        }
        if(req.method==='GET'){
          if(!importHistory)return send(503,{error:'import history unavailable'});
          const kind=url.searchParams.get('kind'),account=url.searchParams.get('account'),month=url.searchParams.get('month'),cursor=Number(url.searchParams.get('cursor')??'0'),limit=Number(url.searchParams.get('limit')??'100');
          if((kind!==null&&!['Register','Plan'].includes(kind))||(month!==null&&!/^\d{4}-\d{2}$/.test(month))||!Number.isSafeInteger(cursor)||cursor<0||!Number.isSafeInteger(limit)||limit<1||limit>500)return send(400,{error:'invalid import history query'});
          return send(200,importHistory.read({kind,account,month,cursor,limit}));
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/agent-jobs/reporting') {
        if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{error:'application/json required'});
        const chunks:any[]=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>(options.maxBodyBytes??24*1024))return send(413,{error:'request body too large'});chunks.push(chunk);}
        let body:any;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(400,{error:'invalid JSON'});}
        if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['commandId','jobId','question','context'].includes(k))||typeof body.commandId!=='string'||!body.commandId||typeof body.jobId!=='string'||!body.jobId||typeof body.question!=='string'||body.question.length>1000||!body.question.trim()||!Array.isArray(body.context??[])||(body.context??[]).length>8)return send(400,{error:'invalid reporting job request'});
        const commandId=body.commandId,jobId=body.jobId,question=body.question.trim(),context=body.context??[];
        if(context.some((m:any)=>!m||typeof m!=='object'||Array.isArray(m)||Object.keys(m).some(k=>k!=='role'&&k!=='content')||!['user','assistant'].includes(m.role)||typeof m.content!=='string'||m.content.length>2000||/(?:bearer\s+|api[_ -]?key\s*[:=]|access[_ -]?token\s*[:=]|sk-[A-Za-z0-9_-]{12,})/i.test(m.content))||/(?:bearer\s+|api[_ -]?key\s*[:=]|access[_ -]?token\s*[:=]|sk-[A-Za-z0-9_-]{12,})/i.test(question))return send(400,{error:'conversation contains invalid fields or credential-like content'});
        const prior=jobs.command(commandId);if(prior){if(prior.jobId!==jobId||prior.payload.question!==question||stableJson(prior.payload.context??[])!==stableJson(context))return send(409,{error:'command ID reused with different payload'});return send(202,{jobId});}
        const sourceLedgerRevision=repo.revision,reportEvents=repo.readStream('unified').map(({operationId:_o,revision:_r,stream:_s,...event})=>event) as unknown as UnifiedEvent[];
        jobs.append({commandId,jobId,expectedRevision:0,type:'queued',payload:{conversationId:`conversation-${jobId}`,questionId:`question-${jobId}`,answerId:null,proposalId:null,sourceLedgerRevision,question,context,kind:'reporting'}});
        const queued=jobs.get(jobId)!;jobs.append({commandId:`${commandId}:started`,jobId,expectedRevision:queued.revision,type:'started',payload:{}});
        const reporting=options.reporting??{enabled:process.env.BUDGET_REPORTING_ENABLED==='true',endpoint:process.env.BUDGET_REPORTING_ENDPOINT,model:process.env.BUDGET_REPORTING_MODEL,apiKey:process.env.BUDGET_REPORTING_API_KEY};
        void Promise.resolve().then(async()=>{try{const result=await askReport({question,context},reportEvents,sourceLedgerRevision,reporting,options.reportingFetch??fetch);const state=jobs.get(jobId)!;if(result.configured===false)jobs.append({commandId:`${commandId}:failed`,jobId,expectedRevision:state.revision,type:'failed',payload:{code:'not-configured',message:'Reporting provider is not configured; no external request was made.'}});else jobs.append({commandId:`${commandId}:completed`,jobId,expectedRevision:state.revision,type:'completed',payload:{answer:result.answer,report:result.report,conversation:[...context,{role:'user',content:question},{role:'assistant',content:result.answer}]}});}catch{try{const state=jobs.get(jobId);if(state?.status==='started')jobs.append({commandId:`${commandId}:failed`,jobId,expectedRevision:state.revision,type:'failed',payload:{code:'provider-failed',message:'Reporting provider request failed; no result was saved.'}});}catch{/* process shutdown leaves started state for explicit interruption on restart */}}});
        return send(202,{jobId});
      }
      if (req.method === 'GET' && url.pathname === '/api/agent-jobs') return send(200,{jobs:jobs.list().filter(job=>jobs.events(job.jobId)[0]?.payload.kind==='reporting')});
      const jobMatch=/^\/api\/agent-jobs\/([^/]+)$/.exec(url.pathname);
      if(req.method==='GET'&&jobMatch){const jobId=decodeURIComponent(jobMatch[1]);if(jobs.events(jobId)[0]?.payload.kind!=='reporting')return send(404,{error:'job not found'});return send(200,{job:jobs.get(jobId),events:jobs.events(jobId)});}
      if (req.method === 'GET' && url.pathname === '/api/category-metadata') {
        const events=repo.readStream('category-metadata').map(({operationId:_o,revision:_r,stream:_s,...event})=>event) as unknown as CategoryMetadataEvent[];
        const projection=projectCategoryMetadata(events,repo.revision);
        const legacy=repo.readStream('unified') as unknown as {category?:string|null}[];
        return send(200,resolveLegacyCategories(legacy,projection));
      }
      if (req.method === 'POST' && url.pathname === '/api/category-metadata/events') {
        const origin=req.headers.origin;if(origin&&origin!==`http://${req.headers.host}`&&origin!==`https://${req.headers.host}`)return send(403,{error:'origin rejected'});
        if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{error:'application/json required'});
        const chunks:any[]=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>(options.maxBodyBytes??256*1024))return send(413,{error:'request body too large'});chunks.push(chunk);}
        let body:any;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(400,{error:'invalid JSON'});}
        if(!body||typeof body!=='object'||Array.isArray(body)||!Array.isArray(body.events)||!body.events.length||!Number.isSafeInteger(body.expectedRevision)||body.expectedRevision<0||typeof body.operationId!=='string'||!body.operationId)return send(400,{error:'invalid category metadata append request'});
        const prior=repo.readOperation(body.operationId);
        if(prior)return send(201,repo.append({operationId:body.operationId,expectedRevision:body.expectedRevision,stream:'category-metadata',events:body.events.map((event:any)=>({...event,operationId:body.operationId,stream:'category-metadata'}))}));
        if(body.expectedRevision!==repo.revision)throw Error(`revision conflict: expected ${body.expectedRevision}, actual ${repo.revision}`);
        const events=repo.readStream('category-metadata').map(({operationId:_o,revision:_r,stream:_s,...event})=>event) as unknown as CategoryMetadataEvent[];
        const appended=body.events.map((event:any)=>({...event,operationId:body.operationId,stream:'category-metadata'}));
        const candidate=appended.map(({operationId:_o,stream:_s,...event}:any)=>event) as CategoryMetadataEvent[];
        projectCategoryMetadata([...events,...candidate],repo.revision+candidate.length);
        return send(201,repo.append({operationId:body.operationId,expectedRevision:body.expectedRevision,stream:'category-metadata',events:appended}));
      }
      if ((req.method === 'GET' || req.method === 'POST') && url.pathname === '/api/accounts') {
        if(req.method==='GET'){const events=repo.readStream('unified').map(({operationId:_o,revision:_r,stream:_s,...e})=>e) as unknown as UnifiedEvent[];const p=projectUnified(events),m=new Map<string,any>();for(const e of events){const x=e as any;if(x.type==='imported-baseline')for(const a of x.accounts)m.set(a.id,{id:a.id,name:a.name??a.id,type:a.type,closed:a.closed??false,source:'imported-baseline'});else if(x.type==='account-created'||x.type==='account-registered')m.set(x.account,{id:x.account,name:x.name,type:x.accountType,closed:false});else if(x.type==='account-renamed'&&m.has(x.account))m.get(x.account).name=x.name;else if(x.type==='account-closed'&&m.has(x.account))m.get(x.account).closed=true;}for(const [id,a] of m)a.balance=a.type==='card'?(p.liabilities[id]??0):(a.type==='tracking'?(p.trackingBalances?.[id]??0):(p.bankBalances[id]??0));return send(200,{revision:repo.revision,accounts:[...m.values()]});}
        const origin=req.headers.origin;if(origin&&origin!==`http://${req.headers.host}`&&origin!==`https://${req.headers.host}`)return send(403,{error:'origin rejected'});if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{error:'application/json required'});const chunks:any[]=[];let size=0;for await(const c of req){size+=c.length;if(size>(options.maxBodyBytes??256*1024))return send(413,{error:'request body too large'});chunks.push(c);}let b:any;try{b=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(400,{error:'invalid JSON'});}const shapes:any={create:['expectedRevision','id','name','openingBalance','openingDate','operationId','type'],register:['action','expectedRevision','id','name','operationId','type'],rename:['action','expectedRevision','id','name','operationId'],close:['action','expectedRevision','id','operationId']};const action=b?.action??'create';if(!b||typeof b!=='object'||Array.isArray(b)||!shapes[action]||stableJson(Object.keys(b).sort())!==stableJson(shapes[action])||typeof b.operationId!=='string'||!b.operationId||!Number.isSafeInteger(b.expectedRevision)||b.expectedRevision<0||typeof b.id!=='string'||!b.id.trim())return send(400,{error:'invalid account request'});
        const prior=repo.readOperation(b.operationId);if(prior){const saved=(prior.evidence as any)?.event;if(!saved||stableJson((prior.evidence as any).request)!==stableJson(b))throw Error('operation ID reused with different payload');return send(201,repo.append({operationId:b.operationId,expectedRevision:b.expectedRevision,stream:'unified',events:[{...saved,operationId:b.operationId,stream:'unified'}],evidence:prior.evidence}));}if(b.expectedRevision!==repo.revision)throw Error(`revision conflict: expected ${b.expectedRevision}, actual ${repo.revision}`);const current=repo.readStream('unified').map(({operationId:_o,revision:_r,stream:_s,...e})=>e) as unknown as UnifiedEvent[],m=new Map<string,any>();for(const e of current){const x=e as any;if(x.type==='imported-baseline')for(const a of x.accounts)m.set(a.id,{type:a.type,name:a.name??a.id,closed:a.closed??false,imported:true});else if(x.type==='account-created'||x.type==='account-registered')m.set(x.account,{type:x.accountType,name:x.name,closed:false});else if(x.type==='account-renamed'&&m.has(x.account))m.get(x.account).name=x.name;else if(x.type==='account-closed'&&m.has(x.account))m.get(x.account).closed=true;}const old=m.get(b.id),now=new Date().toISOString();let e:any;
        if(b.action==='rename'){if(!old||old.closed||typeof b.name!=='string'||!b.name.trim())throw Error('invalid account rename');e={id:`${b.operationId}:0`,type:'account-renamed',effectiveDate:now.slice(0,10),recordedAt:now,account:b.id,name:b.name.trim()};}
        else if(b.action==='close'){if(!old||old.closed)throw Error('unknown or closed account');const p=projectUnified(current),balance=old.type==='card'?(p.liabilities[b.id]??0):(p.bankBalances[b.id]??0);if(balance!==0||(old.type==='card'&&(p.cardReserves[b.id]??0)!==0))throw Error('account must have zero balance and no outstanding obligations to close');e={id:`${b.operationId}:0`,type:'account-closed',effectiveDate:now.slice(0,10),recordedAt:now,account:b.id};}
        else if(b.action==='register'){if(old||typeof b.name!=='string'||!b.name.trim()||!['checking','savings','cash','card'].includes(b.type))throw Error('invalid account registration');e={id:`${b.operationId}:0`,type:'account-registered',effectiveDate:now.slice(0,10),recordedAt:now,account:b.id,name:b.name.trim(),accountType:b.type};}
        else{if(old||typeof b.name!=='string'||!b.name.trim()||!['checking','savings','cash','card'].includes(b.type)||typeof b.openingDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(b.openingDate)||!Number.isSafeInteger(b.openingBalance))throw Error('invalid account creation');if(b.type==='card'&&b.openingBalance!==0)throw Error('card opening balances are unsupported');if(current.some((x:any)=>x.account===b.id))throw Error('existing account history must be registered without opening');e={id:`${b.operationId}:0`,type:'account-created',effectiveDate:b.openingDate,recordedAt:now,account:b.id,name:b.name.trim(),accountType:b.type,openingBalance:b.openingBalance};}
        projectUnified([...current,e]);return send(201,repo.append({operationId:b.operationId,expectedRevision:b.expectedRevision,stream:'unified',events:[{...e,operationId:b.operationId,stream:'unified'}],evidence:{kind:'account-operation',request:b,event:e}}));
      }
      if (req.method === 'GET' && url.pathname === '/api/cash/projection')
        return send(200, projectCash(repo.readStream('cash') as unknown as CashEvent[], url.searchParams.get('asOfDate') ?? undefined));
      if(req.method==='POST'&&url.pathname==='/api/unified/import/image/preview'){
        const origin=req.headers.origin;if(origin&&origin!==`http://${req.headers.host}`&&origin!==`https://${req.headers.host}`)return send(403,{error:'origin rejected'});
        if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{error:'application/json required'});
        const chunks:any[]=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>3*1024*1024)return send(413,{error:'request body too large'});chunks.push(chunk);}
        let body:any;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(400,{error:'invalid JSON'});}
        if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>k!=='image'))return send(400,{error:'invalid image preview request'});
        const c=options.vision??{enabled:process.env.BUDGET_VISION_ENABLED==='true',endpoint:process.env.BUDGET_VISION_ENDPOINT,model:process.env.BUDGET_VISION_MODEL,apiKey:process.env.BUDGET_VISION_API_KEY};
        return send(200,await previewImage(body.image,c,options.visionFetch??fetch));
      }
      if(req.method==='POST'&&url.pathname==='/api/unified/import/pdf/preview'){
        const origin=req.headers.origin;if(origin&&origin!==`http://${req.headers.host}`&&origin!==`https://${req.headers.host}`)return send(403,{error:'origin rejected'});
        if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{error:'application/json required'});
        const chunks:any[]=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>7*1024*1024)return send(413,{error:'request body too large'});chunks.push(chunk);}
        let body:any;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(400,{error:'invalid JSON'});}
        if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>k!=='pdf')||!body.pdf||Object.keys(body.pdf).some(k=>!['filename','mediaType','data'].includes(k)))return send(400,{error:'invalid PDF preview request'});
        const extracted=await extractPdfText(body.pdf);
        const c=options.reporting??{enabled:process.env.BUDGET_REPORTING_ENABLED==='true',endpoint:process.env.BUDGET_REPORTING_ENDPOINT,model:process.env.BUDGET_REPORTING_MODEL,apiKey:process.env.BUDGET_REPORTING_API_KEY};
        return send(200,await previewPdfText(extracted,c));
      }
      if (req.method === 'GET' && url.pathname === '/api/unified/projection') {
        const events=repo.readStream('unified').map(({operationId: _operationId, revision: _revision, stream: _stream, ...event})=>event) as unknown as UnifiedEvent[];
        const asOfDate = url.searchParams.get('asOfDate') ?? undefined;
        const projection = projectUnified(events, asOfDate);
        if (asOfDate !== undefined) return send(200, projection);
        const monthNow = new Date();
        const month = `${monthNow.getFullYear()}-${String(monthNow.getMonth()+1).padStart(2,'0')}`;
        let planRows: {sourceHash?:unknown;normalized?:unknown}[] = [];
        const baseline=events.find((event):event is Extract<UnifiedEvent,{type:'imported-baseline'}>=>event.type==='imported-baseline');
        if (baseline && baseline.effectiveDate.slice(0,7)===month) {
          try {
            planRows = importHistory?.readPlanMonth(baseline.sourceHash,month) ?? [];
          } catch {
            // Import history is display-only; malformed history must not break live projection.
          }
        }
        return send(200, {...projection,budgetMonth:currentBudgetMonth(events,planRows,monthNow)});
      }
      if (req.method === 'GET' && url.pathname === '/api/unified/report') {
        const events=repo.readStream('unified').map(({operationId: _operationId, revision: _revision, stream: _stream, ...event})=>event) as unknown as UnifiedEvent[];
        const query={startDate:url.searchParams.get('startDate'),endDate:url.searchParams.get('endDate'),groupBy:url.searchParams.get('groupBy'),...(url.searchParams.has('category')?{category:url.searchParams.get('category')}:{}),...(url.searchParams.has('account')?{account:url.searchParams.get('account')}:{})};
        return send(200,buildReport(events,repo.revision,query));
      }
      if (req.method === 'GET' && url.pathname === '/api/unified/report/status') {
        const c=options.reporting??{enabled:process.env.BUDGET_REPORTING_ENABLED==='true',endpoint:process.env.BUDGET_REPORTING_ENDPOINT,model:process.env.BUDGET_REPORTING_MODEL,apiKey:process.env.BUDGET_REPORTING_API_KEY};
        return send(200,{configured:c.enabled&&!!c.endpoint&&!!c.model&&!!c.apiKey});
      }
      if (req.method === 'POST' && url.pathname === '/api/unified/report/ask') {
        if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{error:'application/json required'});
        const chunks:any[]=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>(options.maxBodyBytes??24*1024))return send(413,{error:'request body too large'});chunks.push(chunk);}
        let body:any;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(400,{error:'invalid JSON'});}
        const reporting=options.reporting??{enabled:process.env.BUDGET_REPORTING_ENABLED==='true',endpoint:process.env.BUDGET_REPORTING_ENDPOINT,model:process.env.BUDGET_REPORTING_MODEL,apiKey:process.env.BUDGET_REPORTING_API_KEY};
        return send(200,await askReport(body,repo.readStream('unified').map(({operationId:_o,revision:_r,stream:_s,...event})=>event) as unknown as UnifiedEvent[],repo.revision,reporting));
      }
      if (req.method === 'POST' && url.pathname === '/api/unified/proposal/ask') {
        if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{error:'application/json required'});
        const chunks:any[]=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>(options.maxBodyBytes??24*1024))return send(413,{error:'request body too large'});chunks.push(chunk);}
        let body:any;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(400,{error:'invalid JSON'});}
        const c=options.reporting??{enabled:process.env.BUDGET_REPORTING_ENABLED==='true',endpoint:process.env.BUDGET_REPORTING_ENDPOINT,model:process.env.BUDGET_REPORTING_MODEL,apiKey:process.env.BUDGET_REPORTING_API_KEY};
        const events=repo.readStream('unified').map(({operationId:_o,revision:_r,stream:_s,...event})=>event) as unknown as UnifiedEvent[];
        const metadataEvents=repo.readStream('category-metadata').map(({operationId:_o,revision:_r,stream:_s,...event})=>event) as unknown as CategoryMetadataEvent[];
        const metadata=resolveLegacyCategories(events as unknown as {category?:string|null}[],projectCategoryMetadata(metadataEvents,repo.revision));
        return send(200,await askBudgetProposal(body,events,repo.revision,c,fetch,metadata));
      }
      if (req.method === 'GET' && url.pathname === '/api/unified/sync-info')
        return send(200,{dbId:repo.databaseId,databaseId:repo.databaseId,revision:repo.revision});
      if (req.method === 'GET' && url.pathname === '/api/unified/sync') {
        const after=Number(url.searchParams.get('after')??'0'), span=Number(url.searchParams.get('span')??'100'), limit=Number(url.searchParams.get('limit')??'100');
        if(!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(span)||span<1||span>1000||!Number.isSafeInteger(limit)||limit<1||limit>1000)return send(400,{error:'invalid sync cursor'});
        return send(200,repo.readUnifiedSync(after,span,limit));
      }
      if (req.method === 'GET' && url.pathname === '/api/unified/events') {
        const after=Number(url.searchParams.get('after') ?? '0');
        if (!Number.isSafeInteger(after) || after < 0) return send(400,{error:'invalid cursor'});
        const events=repo.readStream('unified').filter(e=>Number(e.revision)>after);
        return send(200,{events,cursor:repo.revision});
      }
      if (req.method === 'GET' && url.pathname === '/api/unified/reconciliation')
        return send(200,{records:repo.readOperationsWithEvidence('card-reconciliation').map(x=>({receipt:x.receipt,evidence:x.evidence,status:'snapshot-bound'}))});
      const bankReconMatch=/^\/api\/accounts\/([^/]+)\/reconciliation\/(preview|approve)$/.exec(url.pathname);
      if ((req.method==='POST'&&bankReconMatch)||(req.method==='GET'&&url.pathname==='/api/accounts/reconciliations')) {
        if(req.method==='GET')return send(200,{records:repo.readOperationsWithEvidence('bank-reconciliation').map(x=>({receipt:x.receipt,evidence:x.evidence,status:'snapshot-bound'}))});
        const origin=req.headers.origin;if(origin&&origin!==`http://${req.headers.host}`&&origin!==`https://${req.headers.host}`)return send(403,{error:'origin rejected'});
        if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{error:'application/json required'});
        const chunks:any[]=[];let size=0;for await(const c of req){size+=c.length;if(size>(options.maxBodyBytes??256*1024))return send(413,{error:'request body too large'});chunks.push(c);}
        let b:any;try{b=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(400,{error:'invalid JSON'});}
        const accountId=decodeURIComponent(bankReconMatch![1]),approving=bankReconMatch![2]==='approve';
        if(!b||typeof b!=='object'||Array.isArray(b)||typeof b.accountType!=='string'||typeof b.accountName!=='string'||typeof b.cutoff!=='string'||!Number.isSafeInteger(b.statedClosingBalance)||!Array.isArray(b.reviewedIds)||b.completeHistory!==true||(approving&&(typeof b.operationId!=='string'||!b.operationId||!Number.isSafeInteger(b.sourceRevision)||!b.preview)))return send(400,{error:'invalid bank reconciliation request'});
        const {operationId,sourceRevision,preview,...request}=b;
        if(approving){const old=repo.readOperation(operationId);if(old){const e=old.evidence as any;if(!e||stableJson(e.request)!==stableJson(request)||stableJson(e.preview)!==stableJson(preview)||e.sourceRevision!==sourceRevision)throw Error('operation ID reused with different payload');return send(201,old.receipt);}}
        const events=repo.readStream('unified').map(({operationId:_o,revision:_r,stream:_s,...e})=>e) as unknown as UnifiedEvent[];
        const result=previewBankReconciliation({events,sourceRevision:repo.revision,accountId,accountType:b.accountType,accountName:b.accountName,cutoff:b.cutoff,statedClosingBalance:b.statedClosingBalance,reviewedIds:b.reviewedIds,completeHistory:b.completeHistory});
        if(!approving)return send(200,result);
        if(sourceRevision!==repo.revision)throw Error(`revision conflict: expected ${sourceRevision}, actual ${repo.revision}`);
        if(stableJson(result)!==stableJson(preview))throw Error('reconciliation preview does not match current request and revision');
        if(result.discrepancy!==0)throw Error('reconciliation requires zero discrepancy');
        return send(201,repo.append({operationId,expectedRevision:sourceRevision,stream:'unified',events:[],evidence:{kind:'bank-reconciliation',request,preview,sourceRevision}}));
      }
      if (req.method === 'POST' && (url.pathname === '/api/unified/reconciliation/preview' || url.pathname === '/api/unified/reconciliation/approve')) {
        const origin=req.headers.origin;if(origin&&origin!==`http://${req.headers.host}`&&origin!==`https://${req.headers.host}`)return send(403,{error:'origin rejected'});
        if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{error:'application/json required'});
        const chunks:any[]=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>(options.maxBodyBytes??256*1024))return send(413,{error:'request body too large'});chunks.push(chunk);}
        let body:any;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(400,{error:'invalid JSON'});}
        const approving=url.pathname.endsWith('/approve');
        if(!body||typeof body!=='object'||Array.isArray(body)||typeof body.account!=='string'||typeof body.cutoff!=='string'||!Array.isArray(body.includedTransactionIds)||typeof body.completeHistory!=='boolean'||(body.statementLiabilityMinor===undefined&&body.statementBalanceMinor===undefined)||(body.statementLiabilityMinor!==undefined&&!Number.isSafeInteger(body.statementLiabilityMinor))||(body.statementBalanceMinor!==undefined&&!Number.isSafeInteger(body.statementBalanceMinor))||(approving&&(typeof body.operationId!=='string'||!body.operationId||!Number.isSafeInteger(body.sourceRevision)||!body.preview)))return send(400,{error:'invalid reconciliation request'});
        const {operationId,sourceRevision,preview,...request}=body;
        if(approving){const old=repo.readOperation(operationId);if(old){const e=old.evidence as any;if(!e||stableJson(e.request)!==stableJson(request)||stableJson(e.preview)!==stableJson(preview)||e.sourceRevision!==sourceRevision)throw Error('operation ID reused with different payload');return send(201,old.receipt);}}
        const events=repo.readStream('unified').map(({operationId:_o,revision:_r,stream:_s,...event})=>event) as unknown as UnifiedEvent[];
        const signedStatementBalance=request.statementBalanceMinor??-request.statementLiabilityMinor;
        const result=previewReconciliation({events,sourceRevision:repo.revision,account:request.account,cutoff:request.cutoff,statementBalanceMinor:signedStatementBalance,includedTransactionIds:request.includedTransactionIds,completeHistoryAttested:request.completeHistory});
        if(!approving)return send(200,result);
        if(sourceRevision!==repo.revision)throw Error(`revision conflict: expected ${sourceRevision}, actual ${repo.revision}`);
        if(stableJson(result)!==stableJson(preview))throw Error('reconciliation preview does not match current request and revision');
        if(!result.reconcilable||!request.completeHistory)throw Error('reconciliation requires zero discrepancy and complete history');
        const evidence={kind:'card-reconciliation',request,preview,sourceRevision};
        return send(201,repo.append({operationId,expectedRevision:sourceRevision,stream:'unified',events:[],evidence}));
      }
      const bankCsvMatch=/^\/api\/accounts\/([^/]+)\/import\/csv\/(preview|apply)$/.exec(url.pathname);
      if(req.method==='POST'&&bankCsvMatch){
        const origin=req.headers.origin;if(origin&&origin!==`http://${req.headers.host}`&&origin!==`https://${req.headers.host}`)return send(403,{error:'origin rejected'});
        if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{error:'application/json required'});
        const chunks:any[]=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>(options.maxBodyBytes??2*1024*1024))return send(413,{error:'request body too large'});chunks.push(chunk);}
        let body:any;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(400,{error:'invalid JSON'});}
        const applying=bankCsvMatch[2]==='apply',accountId=decodeURIComponent(bankCsvMatch[1]);
        const allowed=['csv','mapping','expectedRevision',...(applying?['decisions','operationId','preview']:[])];
        if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!allowed.includes(k))||typeof body.csv!=='string'||!body.mapping||!Number.isSafeInteger(body.expectedRevision)||body.expectedRevision<0||(applying&&(!Array.isArray(body.decisions)||typeof body.operationId!=='string'||!body.operationId||!body.preview)))return send(400,{error:'invalid bank CSV request'});
        const mapping=body.mapping as BankMapping,sourceHash=createHash('sha256').update(body.csv,'utf8').digest('hex');
        const sourceRevision=repo.revision;
        const all=repo.readStream('unified').map(({operationId:_o,revision:_r,stream:_s,...e})=>e) as unknown as UnifiedEvent[];
        const registry=new Map<string,any>();for(const e of all){const x=e as any;if(x.type==='account-created'||x.type==='account-registered')registry.set(x.account,{type:x.accountType,closed:false,name:x.name});else if(x.type==='account-closed'&&registry.has(x.account))registry.get(x.account).closed=true;else if(x.type==='account-renamed'&&registry.has(x.account))registry.get(x.account).name=x.name;}
        const account=registry.get(accountId);if(!account||account.closed||!['checking','savings'].includes(account.type))throw Error('bank CSV requires an open registered checking or savings account');
        const old=applying?repo.readOperation(body.operationId):undefined;
        const request={accountId,csv:body.csv,mapping};
        if(old){const ev=old.evidence as any;if(!ev||stableJson(ev.request)!==stableJson(request)||stableJson(ev.decisions)!==stableJson(body.decisions)||stableJson(ev.preview)!==stableJson(body.preview)||ev.expectedRevision!==body.expectedRevision)throw Error('operation ID reused with different payload');return send(201,old.receipt);}
        const sourceMappingKey=`${accountId}:${sourceHash}:${createHash('sha256').update(stableJson(mapping)).digest('hex')}`;
        if(applying&&repo.findOperationByEvidence('sourceMappingKey',sourceMappingKey))throw Error('this bank CSV source and mapping were already applied');
        if(body.expectedRevision!==sourceRevision)throw Error(`revision conflict: expected ${body.expectedRevision}, actual ${sourceRevision}`);
        const parsed=parseBankCsv(body.csv,mapping),categoryEvents=repo.readStream('category-metadata').map(({operationId:_o,revision:_r,stream:_s,...e})=>e) as unknown as CategoryMetadataEvent[];
        const categoryProjection=projectCategoryMetadata(categoryEvents,sourceRevision);
        const priorImports=repo.readOperationsWithEvidence('bank-csv-import');
        const movement=(event:any):{account:string;date:string;amount:number;kind:string}|null=>{if(event.type==='income')return {account:event.account,date:event.effectiveDate,amount:event.amount,kind:'income'};if(event.type==='cash-spend')return {account:event.account,date:event.effectiveDate,amount:-event.amount,kind:'expense'};if(event.type==='cash-transfer')return event.fromAccount===accountId?{account:accountId,date:event.effectiveDate,amount:-event.amount,kind:'transfer'}:event.toAccount===accountId?{account:accountId,date:event.effectiveDate,amount:event.amount,kind:'transfer'}:null;if(event.type==='card-payment'&&event.sourceAccount===accountId)return {account:accountId,date:event.effectiveDate,amount:-event.amount,kind:'card-payment'};return null;};
        const rows=parsed.rows.map(row=>{const issues=[...row.issues],knownReferences=priorImports.flatMap(item=>{const evidence:any=item.evidence,priorRow=evidence.preview?.rows?.find((candidate:any)=>candidate.sourceReference===row.sourceReference);return row.sourceReference&&evidence.request?.accountId===accountId&&priorRow?[{priorRow,evidence}]:[];}),matches=row.reviewStatus==='ready'?all.filter(event=>{const m=movement(event);return !!m&&m.account===accountId&&m.date===row.date&&m.amount===row.amountMinor;}).map(event=>({eventId:event.id,kind:movement(event)!.kind})):[];if(knownReferences.some(({priorRow})=>priorRow.date!==row.date||priorRow.amountMinor!==row.amountMinor))issues.push('external reference conflicts with a previously imported row');return {sourceRow:row.sourceRow,raw:row.raw,sourceReference:row.sourceReference,date:row.date,description:row.description,amountMinor:row.amountMinor,direction:row.direction,issues,candidate:row.reviewStatus==='ready'?{type:row.direction==='inflow'?'income':'cash-spend',effectiveDate:row.date,account:accountId,...(row.direction==='outflow'?{category:null}:{}),amount:Math.abs(row.amountMinor!)}:null,matchCandidates:matches,knownExternalReference:knownReferences.length>0,question:issues.length?'Resolve the conflicting source reference before applying.':row.direction==='outflow'?'Choose a known funded category, explicitly match an eligible existing ledger movement, or explicitly ignore.':row.direction==='inflow'?'Confirm genuine external income, explicitly match an eligible existing ledger movement, or explicitly ignore.':'Resolve row evidence before applying.'};});
        const result={accountId,accountType:account.type,sourceHash,sourceRevision,globalRevision:sourceRevision,reconciliationStatus:'not-reconciled',rows};
        if(!applying)return send(200,result);
        if(stableJson(result)!==stableJson(body.preview))throw Error('bank CSV preview does not match current source and revision');
        const rowByOrdinal=new Map(rows.map(row=>[row.sourceRow,row]));const seen=new Set<number>();
        for(const d of body.decisions){if(!d||typeof d!=='object'||Array.isArray(d)||!Number.isSafeInteger(d.sourceRow)||seen.has(d.sourceRow)||!rowByOrdinal.has(d.sourceRow))throw Error('unknown or duplicate row decision');const keys=Object.keys(d).sort().join(',');if(!(['action,sourceRow','action,category,sourceRow','action,candidateId,sourceRow'].includes(keys)))throw Error('invalid row decision shape');seen.add(d.sourceRow);}
        if(seen.size!==rows.length)throw Error('every source row requires an explicit decision');
        const recordedAt=new Date().toISOString(),events:any[]=[];
        for(const d of body.decisions){const row:any=rowByOrdinal.get(d.sourceRow);if(d.action==='ignore')continue;if(row.issues.length||!row.candidate)throw Error('unresolved source row cannot be applied');
          if(d.action==='match-existing'&&typeof d.candidateId==='string'&&row.matchCandidates.some((candidate:any)=>candidate.eventId===d.candidateId))continue;
          if(row.knownExternalReference)throw Error('known external reference must be explicitly matched to its eligible existing ledger movement or ignored');
          if(d.action==='income'&&row.direction==='inflow')events.push({id:`bank-csv:${sourceHash}:${d.sourceRow}`,type:'income',effectiveDate:row.date,recordedAt,account:accountId,amount:row.amountMinor});
          else if(d.action==='cash-spend'&&row.direction==='outflow'&&typeof d.category==='string'&&categoryProjection.categories.some(c=>c.id===d.category&&!c.archived&&c.resolved))events.push({id:`bank-csv:${sourceHash}:${d.sourceRow}`,type:'cash-spend',effectiveDate:row.date,recordedAt,account:accountId,category:d.category,amount:Math.abs(row.amountMinor)});
          else throw Error('decision does not match row direction or uses an unsupported/unknown category; resolve transfers and existing matches in the ledger first');
        }
        projectUnified([...all,...events]);
        return send(201,repo.append({operationId:body.operationId,expectedRevision:sourceRevision,stream:'unified',events:events.map(e=>({...e,operationId:body.operationId,stream:'unified'})),evidence:{kind:'bank-csv-import',request,decisions:body.decisions,preview:body.preview,expectedRevision:sourceRevision,sourceHash,sourceMappingKey}}));
      }
      if(req.method==='POST'&&(url.pathname==='/api/unified/import/csv/preview'||url.pathname==='/api/unified/import/csv/apply')){
        const origin=req.headers.origin;if(origin&&origin!==`http://${req.headers.host}`&&origin!==`https://${req.headers.host}`)return send(403,{error:'origin rejected'});
        if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{error:'application/json required'});
        const chunks:any[]=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>(options.maxBodyBytes??2*1024*1024))return send(413,{error:'request body too large'});chunks.push(chunk);}
        let body:any;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(400,{error:'invalid JSON'});}
        const applying=url.pathname.endsWith('/apply');if(!body||typeof body!=='object'||Array.isArray(body)||typeof body.csv!=='string'||typeof body.sourceFilename!=='string'||!Number.isSafeInteger(body.expectedRevision)||body.expectedRevision<0||typeof body.account!=='string'||!body.account.trim()||!body.mapping||(applying&&(typeof body.operationId!=='string'||!body.operationId||!body.preview)))return send(400,{error:'invalid CSV import request'});
        const {csv,sourceFilename,account,category,mapping,expectedRevision,operationId,preview}=body;const sourceHash=createHash('sha256').update(csv,'utf8').digest('hex');const mappingHash=createHash('sha256').update(stableJson({mapping,account,category:category??null})).digest('hex');const rawRequest={csv,sourceFilename,account,category:category??null,mapping};
        if(applying){const old=repo.readOperation(operationId);if(old){const e=old.evidence as any;if(!e||stableJson(e.request)!==stableJson(rawRequest)||stableJson(e.preview)!==stableJson(preview)||e.expectedRevision!==expectedRevision)throw Error('operation ID reused with different payload');return send(201,old.receipt);}}
        if(applying&&repo.findOperationByEvidence('sourceMappingKey',`${sourceHash}:${mappingHash}`))throw Error('CSV source already imported');
        if(expectedRevision!==repo.revision)throw Error(`revision conflict: expected ${expectedRevision}, actual ${repo.revision}`);
        const parsed=parseCsvImport(csv,mapping as CsvMapping);const rows=parsed.rows;const result={sourceRevision:repo.revision,sourceHash,mappingHash,sourceFilename,account,category:category??null,label:'not-reconciled',rows:rows.map((r,i)=>({rowId:`${sourceHash}:${i+2}`,evidence:{line:i+2,parserRowId:r.rowId},candidate:r.issues.length?null:{type:'card-purchase',effectiveDate:r.effectiveDate,account,category:category??null,amount:r.amountMinor},issues:r.issues}))};
        if(!applying)return send(200,result);if(stableJson(result)!==stableJson(preview))throw Error('preview does not match current request and revision');if(rows.some(r=>r.issues.length||!r.amountMinor||!r.effectiveDate))throw Error('CSV contains invalid rows');
        const recordedAt=new Date().toISOString();const events:UnifiedEvent[]=rows.map((r,i)=>({id:`csv:${sourceHash}:${i+2}`,type:'card-purchase',effectiveDate:r.effectiveDate!,recordedAt,account,category:category??null,amount:r.amountMinor!}));projectUnified([...repo.readStream('unified').map(({operationId:_o,revision:_r,stream:_s,...event})=>event) as unknown as UnifiedEvent[],...events]);
        return send(201,repo.append({operationId,expectedRevision,stream:'unified',events:events.map(e=>({...e,operationId,stream:'unified'})),evidence:{request:rawRequest,preview,expectedRevision,sourceHash,mappingHash,sourceMappingKey:`${sourceHash}:${mappingHash}`}}));
      }
      if (req.method === 'POST' && (url.pathname === '/api/unified/proposal/preview' || url.pathname === '/api/unified/proposal/apply')) {
        const origin=req.headers.origin;
        if(origin&&origin!==`http://${req.headers.host}`&&origin!==`https://${req.headers.host}`)return send(403,{error:'origin rejected'});
        if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{error:'application/json required'});
        const chunks:any[]=[];let size=0,tooLarge=false;for await(const chunk of req){size+=chunk.length;if(size>(options.maxBodyBytes??256*1024))tooLarge=true;else if(!tooLarge)chunks.push(chunk);}
        if(tooLarge)return send(413,{error:'request body too large'});
        let body:any;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(400,{error:'invalid JSON'});}
        const applying=url.pathname.endsWith('/apply');
        if(!body||typeof body!=='object'||Array.isArray(body)||!Number.isSafeInteger(body.expectedRevision)||body.expectedRevision<0||(applying&&(typeof body.operationId!=='string'||!body.operationId||!body.preview)))return send(400,{error:'invalid proposal request'});
        const {expectedRevision,operationId,preview,...rawInput}=body;
        const rawRequest=applying?Object.fromEntries(Object.entries(rawInput).filter(([key])=>key!=='operationId')):rawInput;
        if(applying){
          if(!rawRequest||typeof operationId!=='string'||!operationId)throw Error('operationId required');
          const existing=repo.readOperation(operationId);
          if(existing){
            const evidence=existing.evidence as any;
            if(!evidence||stableJson(evidence.request)!==stableJson(rawRequest)||stableJson(evidence.preview)!==stableJson(preview)||evidence.expectedRevision!==expectedRevision)throw Error('operation ID reused with different payload');
            return send(201,existing.receipt);
          }
        }
        if(expectedRevision!==repo.revision)throw Error(`revision conflict: expected ${expectedRevision}, actual ${repo.revision}`);
        const events=repo.readStream('unified').map(({operationId:_o,revision:_r,stream:_s,...event})=>event) as unknown as UnifiedEvent[];
        const metadataEvents=repo.readStream('category-metadata').map(({operationId:_o,revision:_r,stream:_s,...event})=>event) as unknown as CategoryMetadataEvent[];
        const metadataProjection=resolveLegacyCategories(events as unknown as {category?:string|null}[],projectCategoryMetadata(metadataEvents,repo.revision));
        const proposal=proposeUnifiedBudget({...rawRequest,events,metadata:metadataProjection,sourceRevision:repo.revision} as UnifiedBudgetProposalRequest);
        if(!applying)return send(200,proposal);
        if(stableJson(proposal)!==stableJson(preview))throw Error('proposal preview does not match current request and revision');
        if(!proposal.eligible||proposal.fundingRequirementMinor<=0)throw Error('proposal has no positive top-up');
        const recordedAt=new Date().toISOString(),effectiveDate=`${proposal.targetMonth}-01`;
        const allocations=proposal.rows.filter(r=>r.deltaMinor>0).map((r,i)=>({id:`proposal:${operationId}:${i}`,operationId,type:'allocation',effectiveDate,recordedAt,category:r.categoryId,delta:r.deltaMinor,stream:'unified'}));
        const metadata={request:rawRequest,preview,expectedRevision};
        return send(201,repo.append({operationId,expectedRevision,stream:'unified',events:allocations,evidence:metadata}));
      }
      if (req.method === 'POST' && url.pathname === '/api/unified/events') {
        const origin=req.headers.origin;
        if (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) return send(403,{error:'origin rejected'});
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') return send(415,{error:'application/json required'});
        const chunks: any[]=[]; let size=0; let tooLarge=false;
        for await (const chunk of req) { size+=chunk.length; if(size>(options.maxBodyBytes ?? 256*1024)) tooLarge=true; else if(!tooLarge) chunks.push(chunk); }
        if(tooLarge) return send(413,{error:'request body too large'});
        let body:any; try { body=JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(400,{error:'invalid JSON'}); }
        if(!body || typeof body!=='object' || Array.isArray(body) || !Array.isArray(body.events) || !body.events.length || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision<0 || typeof body.operationId!=='string' || !body.operationId) return send(400,{error:'invalid append request'});
        const current=repo.readStream('unified').map(({operationId: _operationId, revision: _revision, stream: _stream, ...event})=>event) as unknown as UnifiedEvent[];
        const appended=body.events.map((event: any)=>({...event,operationId:body.operationId,stream:'unified'}));
        if(repo.readOperation(body.operationId))return send(201,repo.append({...body,stream:'unified',events:appended}));
        try {
          const candidate=appended.map(({operationId: _operationId, stream: _stream, ...event}: any)=>event) as UnifiedEvent[];
          if(candidate.some((e:any)=>['account-created','account-registered','account-renamed','account-closed'].includes(e.type)))throw Error('account metadata must use /api/accounts');
          const registry=new Map<string,any>();let hasBaseline=false;for(const e of current as any[]){if(e.type==='imported-baseline'){hasBaseline=true;for(const a of e.accounts)registry.set(a.id,{type:a.type,closed:a.closed??false});}else if(e.type==='account-created'||e.type==='account-registered')registry.set(e.account,{type:e.accountType,closed:false});else if(e.type==='account-closed'&&registry.has(e.account))registry.get(e.account).closed=true;}
          if(candidate.some((e:any)=>e.type==='imported-baseline')){if(current.length)throw Error('imported baseline can only initialize an empty ledger');}
          for(const e of candidate as any[]){const requireType=(id:string,types:string[])=>{const a=registry.get(id);if(!a){if(hasBaseline)throw Error(`unknown account: ${id}`);return;}if(a.closed||!types.includes(a.type))throw Error('account type does not allow this event');};if(e.type==='cash-opening'){if(registry.has(e.account))throw Error('registered account cannot receive duplicate cash-opening');}else if(e.type==='income'||e.type==='cash-spend')requireType(e.account,['checking','savings','cash']);else if(e.type==='cash-transfer'){requireType(e.fromAccount,['checking','savings','cash']);requireType(e.toAccount,['checking','savings','cash']);}else if(e.type==='card-purchase'||e.type==='card-refund'||e.type==='card-payment'||e.type==='reserve-allocation')requireType(e.account,['card']);if(e.type==='card-payment')requireType(e.sourceAccount,['checking','savings','cash']);if(e.type==='reserve-allocation')requireType(e.sourceAccount,['checking','savings','cash']);}
          projectUnified([...current,...candidate]);
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'duplicate event ID') throw error;
          return send(201,repo.append({...body,stream:'unified',events:appended}));
        }
        return send(201,repo.append({...body,stream:'unified',events:appended}));
      }
      if (req.method === 'POST' && url.pathname === '/api/cash/events') {
        const origin = req.headers.origin;
        if (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) return send(403,{error:'origin rejected'});
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') return send(415,{error:'application/json required'});
        const chunks: any[]=[]; let size=0; let tooLarge=false;
        for await (const chunk of req) { size += chunk.length; if (size > (options.maxBodyBytes ?? 256*1024)) tooLarge=true; else if (!tooLarge) chunks.push(chunk); }
        if (tooLarge) return send(413,{error:'request body too large'});
        let body: any; try { body=JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(400,{error:'invalid JSON'}); }
        if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.events) || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0 || typeof body.operationId !== 'string' || !body.operationId) return send(400,{error:'invalid append request'});
        const cashEvents=body.events.map((event: any)=>({...event,operationId:body.operationId,stream:'cash'}));
        const request={...body,events:cashEvents,stream:'cash' as const};
        try { projectCash([...repo.readStream('cash') as unknown as CashEvent[], ...cashEvents as CashEvent[]]); }
        catch (error) { if (!(error instanceof Error) || error.message !== 'duplicate event ID') throw error; return send(201,repo.append(request)); }
        return send(201,repo.append(request));
      }
      if (req.method === 'GET' && url.pathname === '/api/events') {
        const after = Number(url.searchParams.get('after') ?? '0');
        if (!Number.isSafeInteger(after) || after < 0) return send(400,{error:'invalid cursor'});
        const events = repo.readStream('card').filter(e => Number(e.revision) > after);
        return send(200,{events,cursor:repo.revision});
      }
      if (req.method === 'GET' && url.pathname === '/api/projection') {
        const month = url.searchParams.get('month') ?? undefined;
        return send(200, project(repo.readStream('card') as unknown as BudgetEvent[], month));
      }
      if (req.method === 'POST' && url.pathname === '/api/events') {
        const origin = req.headers.origin;
        if (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) return send(403,{error:'origin rejected'});
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') return send(415,{error:'application/json required'});
        const chunks: any[]=[]; let size=0; let tooLarge=false;
        for await (const chunk of req) { size += chunk.length; if (size > (options.maxBodyBytes ?? 256*1024)) tooLarge=true; else if (!tooLarge) chunks.push(chunk); }
        if (tooLarge) return send(413,{error:'request body too large'});
        let body: any; try { body=JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(400,{error:'invalid JSON'}); }
        if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.events) || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0 || typeof body.operationId !== 'string' || !body.operationId) return send(400,{error:'invalid append request'});
        const current=repo.readStream('card') as unknown as BudgetEvent[];
        try {
          const prospective=[...current,...body.events.map((e: any,i: number)=>({...e,stream:'card',revision:body.expectedRevision+1+i}))];
          project(prospective);
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'duplicate event ID') throw error;
          // An exact retry is resolved by the repository's durable receipt; changed payloads conflict there.
          const receipt=repo.append({...body,stream:'card',events:body.events.map((e: any)=>({...e,stream:'card'}))});
          return send(201,receipt);
        }
        const receipt=repo.append({...body,stream:'card',events:body.events.map((e: any)=>({...e,stream:'card'}))});
        return send(201,receipt);
      }
      return send(404,{error:'not found'});
    } catch (error) {
      const message=error instanceof Error ? error.message : 'request failed';
      const status=/revision conflict|operation ID reused|duplicate event ID|CSV source already imported|bank CSV source and mapping|bank CSV preview does not match current source|conflicting immutable import row|sourceHash must match/.test(message) ? 409 : /reporting provider|provider returned|provider requested|aborted|fetch failed/i.test(message) ? 502 : 400;
      return send(status,{error:message});
    }
  });
  const close=server.close.bind(server);
  server.close=(callback?: (err?: Error)=>void) => { close((err?: Error)=>{jobs.close();importHistory?.close();repo.close(); callback?.(err);}); return server; };
  return server;
}
