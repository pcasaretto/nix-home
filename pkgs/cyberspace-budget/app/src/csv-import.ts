export type CsvMapping = Readonly<{date:string;description:string;amount:string;reference?:string;dateFormat:'YYYY-MM-DD';sign:'positive-expense'|'negative-expense';delimiter?:','|';'}>;
export type CsvRow = Readonly<{rowId:string;description:string;amountMinor:number|null;effectiveDate:string|null;issues:string[]}>;
const MAX_BYTES=1_000_000, MAX_ROWS=2_000;
function records(text:string,delimiter:string):string[][] {
  const out:string[][]=[];let row:string[]=[],field='',quoted=false;
  for(let i=0;i<text.length;i++){const c=text[i];if(quoted){if(c==='"'&&text[i+1]==='"'){field+='"';i++;}else if(c==='"')quoted=false;else field+=c;continue;}
    if(c==='"'){if(field)throw Error('invalid CSV quote');quoted=true;}else if(c===delimiter){row.push(field);field='';}else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(field);field='';if(row.some(x=>x.trim()))out.push(row);row=[];}else field+=c;
    if(out.length>MAX_ROWS+1)throw Error('CSV exceeds row limit');
  }
  if(quoted)throw Error('unterminated CSV quote');row.push(field);if(row.some(x=>x.trim()))out.push(row);if(out.length>MAX_ROWS+1)throw Error('CSV exceeds row limit');return out;
}
export function parseCsvImport(input:string|Uint8Array,mapping:CsvMapping){
  let text:string;if(typeof input==='string'){text=input;if(new TextEncoder().encode(text).length>MAX_BYTES)throw Error('CSV exceeds upload limit');}else{if(input.byteLength>MAX_BYTES)throw Error('CSV exceeds upload limit');try{text=new TextDecoder('utf-8',{fatal:true}).decode(input);}catch{throw Error('CSV must be valid UTF-8');}}
  if(text.charCodeAt(0)===0xfeff)text=text.slice(1);const table=records(text,mapping.delimiter??',');if(!table.length)throw Error('CSV is empty');
  const headers=table[0].map(x=>x.trim());for(const col of [mapping.date,mapping.description,mapping.amount,...(mapping.reference?[mapping.reference]:[])])if(!headers.includes(col))throw Error(`missing mapped column: ${col}`);
  const ix=(key:string)=>headers.indexOf(key);const rows=table.slice(1).map((r,i)=>{const issues:string[]=[];if(r.length!==headers.length)issues.push('column count mismatch');const date=r[ix(mapping.date)]??'',description=(r[ix(mapping.description)]??'').trim(),amountText=(r[ix(mapping.amount)]??'').trim(),ref=mapping.reference?(r[ix(mapping.reference)]??'').trim():'';
    const dateOk=/^\d{4}-\d{2}-\d{2}$/.test(date)&&!Number.isNaN(Date.parse(`${date}T00:00:00Z`))&&new Date(`${date}T00:00:00Z`).toISOString().slice(0,10)===date;if(!dateOk)issues.push('date must be unambiguous YYYY-MM-DD');
    const match=/^(?:\d+)(?:\.\d{1,2})?$/.exec(amountText);let amountMinor:number|null=null;if(!match)issues.push('amount must be unsigned decimal with dot and at most two fractional digits');else{const [whole,frac='']=amountText.split('.');const cents=BigInt(whole)*100n+BigInt((frac+'00').slice(0,2));if(cents<=0n||cents>BigInt(Number.MAX_SAFE_INTEGER))issues.push('amount outside supported positive range');else amountMinor=Number(cents);}
    if(!description)issues.push('description is required');if(mapping.sign!=='positive-expense'&&mapping.sign!=='negative-expense')issues.push('explicit expense sign convention required');
    return {rowId:ref||`row-${i+2}`,description,amountMinor:issues.length?null:amountMinor,effectiveDate:dateOk?date:null,issues};});return {headers,rows};
}
