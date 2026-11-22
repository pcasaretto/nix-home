export type BankDecimalMark = '.';
export type BankMapping = Readonly<{
  date: string; description: string; reference?: string;
  amount?: string; positiveMeans?: 'inflow';
  debit?: string; credit?: string;
  dateFormat: 'YYYY-MM-DD'; decimalMark: BankDecimalMark; delimiter: ',' | ';';
  zeroAmount: 'review' | 'reject'; missingAmount: 'review' | 'reject';
}>;
export type BankRow = Readonly<{
  sourceRow: number; sourceReference: string | null; raw: Readonly<Record<string,string>>;
  date: string | null; description: string; amountMinor: number | null;
  direction: 'inflow' | 'outflow' | null; issues: readonly string[];
  categoryStatus: 'not-applicable' | 'needs-review';
  reviewStatus: 'ready' | 'unresolved';
}>;
export type BankMatchCandidate = Readonly<{ id:string; externalReference?:string; linkedEventId?:string; kind:'ledger'|'transfer'|'card-payment'; amountMinor?:number; date?:string; description?:string }>;
export type BankMatch = Readonly<{sourceRow:number; candidateIds:readonly string[]; status:'new'|'exact-reference'|'linked-event'|'ambiguous'|'review'}>;
const MAX_BYTES=1_000_000, MAX_ROWS=2_000;
function decode(input:string|Uint8Array):string {
 let text:string;
 if(typeof input==='string'){if(new TextEncoder().encode(input).length>MAX_BYTES)throw Error('CSV exceeds upload limit');text=input;}
 else {if(input.byteLength>MAX_BYTES)throw Error('CSV exceeds upload limit');try{text=new TextDecoder('utf-8',{fatal:true}).decode(input);}catch{throw Error('CSV must be valid UTF-8');}}
 return text.charCodeAt(0)===0xfeff?text.slice(1):text;
}
function parseRecords(text:string,d:string):string[][] {
 const out:string[][]=[];let row:string[]=[],field='',quoted=false,closed=false;
 for(let i=0;i<text.length;i++){const c=text[i];if(quoted){if(c==='"'&&text[i+1]==='"'){field+='"';i++;}else if(c==='"'){quoted=false;closed=true;}else field+=c;continue;}
 if(closed&&c!==d&&c!=='\r'&&c!=='\n')throw Error('invalid CSV characters after closing quote');
 if(c==='"'){if(field)throw Error('invalid CSV quote');quoted=true;}else if(c===d){row.push(field);field='';closed=false;}else if(c==='\r'||c==='\n'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(field);if(row.some(v=>v.trim()))out.push(row);row=[];field='';closed=false;}else field+=c;
 if(out.length>MAX_ROWS+1)throw Error('CSV exceeds row limit');}
 if(quoted)throw Error('unterminated CSV quote');row.push(field);if(row.some(v=>v.trim()))out.push(row);if(out.length>MAX_ROWS+1)throw Error('CSV exceeds row limit');return out;
}
function validDate(s:string){if(!/^\d{4}-\d{2}-\d{2}$/.test(s))return false;const d=new Date(`${s}T00:00:00Z`);return !Number.isNaN(d.valueOf())&&d.toISOString().slice(0,10)===s;}
function money(s:string):bigint|null {if(!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(s))return null;const [w,f='']=s.split('.');return BigInt(w)*100n+BigInt((f+'00').slice(0,2));}
export function parseBankCsv(input:string|Uint8Array,m:BankMapping){
 if(!m||typeof m!=='object'||m.dateFormat!=='YYYY-MM-DD'||m.decimalMark!=='.'||!([',',';'] as string[]).includes(m.delimiter))throw Error('invalid bank CSV mapping');
 const allowed=new Set(['date','description','reference','amount','positiveMeans','debit','credit','dateFormat','decimalMark','delimiter','zeroAmount','missingAmount']);if(Object.keys(m).some(k=>!allowed.has(k))||typeof m.date!=='string'||typeof m.description!=='string'||(m.reference!==undefined&&typeof m.reference!=='string'))throw Error('invalid bank CSV mapping shape');
 const signed=typeof m.amount==='string'&&m.positiveMeans==='inflow'&&m.debit===undefined&&m.credit===undefined;
 const split=typeof m.debit==='string'&&typeof m.credit==='string'&&m.debit!==m.credit&&m.amount===undefined&&m.positiveMeans===undefined;
 if(!signed&&!split)throw Error('map one signed inflow amount or distinct debit and credit columns');
 if(!['review','reject'].includes(m.zeroAmount)||!['review','reject'].includes(m.missingAmount))throw Error('invalid empty/zero amount policy');
 const records=parseRecords(decode(input),m.delimiter);if(!records.length)throw Error('CSV is empty');const headers=records[0].map(x=>x.trim());if(new Set(headers).size!==headers.length)throw Error('duplicate CSV header');
 const required=[m.date,m.description,...(m.reference?[m.reference]:[]),...(signed?[m.amount!]:[m.debit!,m.credit!])];for(const c of required)if(!headers.includes(c))throw Error(`missing mapped column: ${c}`);
 const rows=records.slice(1).map((cells,index)=>{const raw:Record<string,string>={};headers.forEach((h,i)=>raw[h]=cells[i]??'');const issues:string[]=[];if(cells.length!==headers.length)issues.push('column count mismatch');const ds=raw[m.date],description=raw[m.description].trim(),ref=m.reference?raw[m.reference].trim()||null:null;if(!validDate(ds))issues.push('date must be valid YYYY-MM-DD');
 let value:bigint|null=null, direction:'inflow'|'outflow'|null=null;
 if(signed){const s=raw[m.amount!].trim();if(!s)issues.push(m.missingAmount==='reject'?'amount is required':'amount missing; review required');else {const mt=/^(-?)(.*)$/.exec(s)!,n=money(mt[2]);if(n===null)issues.push('amount must use decimal dot and at most two fractional digits');else {value=mt[1]? -n:n;direction=value>=0n?'inflow':'outflow';}}}
 else {const d=raw[m.debit!].trim(),c=raw[m.credit!].trim();const dv=d?money(d):null,cv=c?money(c):null;if((d&&dv===null)||(c&&cv===null))issues.push('debit/credit must use decimal dot and at most two fractional digits');else if(dv!==null&&cv!==null&&dv!==0n&&cv!==0n)issues.push('debit and credit both nonzero');else if(dv===null&&cv===null)issues.push(m.missingAmount==='reject'?'amount is required':'amount missing; review required');else {value=cv!==null?cv:-(dv??0n);direction=value>=0n?'inflow':'outflow';}}
 if(value===0n){issues.push(m.zeroAmount==='reject'?'zero amount rejected':'zero amount; review required');value=null;direction=null;}if(value!==null&&(value>BigInt(Number.MAX_SAFE_INTEGER)||value<BigInt(Number.MIN_SAFE_INTEGER))){issues.push('amount outside safe integer range');value=null;direction=null;}if(!description)issues.push('description is required');
 return {sourceRow:index+2,sourceReference:ref,raw,date:validDate(ds)?ds:null,description,amountMinor:value===null?null:Number(value),direction,issues,categoryStatus:direction==='outflow'?'needs-review':'not-applicable',reviewStatus:issues.length?'unresolved':'ready'} as BankRow;
 });
 const refs=new Map<string,number[]>();for(const r of rows)if(r.sourceReference)refs.set(r.sourceReference,[...(refs.get(r.sourceReference)??[]),r.sourceRow]);const duplicateReferences=new Set([...refs].filter(([,v])=>v.length>1).map(([k])=>k));
 return {headers,rows:rows.map(r=>duplicateReferences.has(r.sourceReference??'')?{...r,issues:[...r.issues,'duplicate source reference; disambiguation required'],reviewStatus:'unresolved' as const}:r),duplicateReferences:[...duplicateReferences]};
}
export function previewBankMatches(rows:readonly BankRow[],account:Readonly<{id:string;registered:true}>,candidates:readonly BankMatchCandidate[]):BankMatch[]{if(!account||account.registered!==true||!account.id.trim())throw Error('selected registered bank account required');return rows.map(row=>{if(row.reviewStatus!=='ready')return {sourceRow:row.sourceRow,candidateIds:[],status:'review'};const exact=row.sourceReference?candidates.filter(c=>c.externalReference===row.sourceReference):[];const linked=candidates.filter(c=>c.linkedEventId&&c.linkedEventId===row.sourceReference);const found=exact.length?exact:linked;if(found.length===1)return {sourceRow:row.sourceRow,candidateIds:[found[0].id],status:found[0].kind==='ledger'?'exact-reference':'linked-event'};if(found.length>1)return {sourceRow:row.sourceRow,candidateIds:found.map(c=>c.id),status:'ambiguous'};const similar=candidates.filter(c=>c.amountMinor===row.amountMinor&&c.date===row.date&&c.description?.trim().toLowerCase()===row.description.trim().toLowerCase());return {sourceRow:row.sourceRow,candidateIds:similar.map(c=>c.id),status:similar.length?'ambiguous':'new'};});}
