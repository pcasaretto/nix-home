import {describe,it,expect} from 'vitest';
// @ts-ignore
import {mkdtempSync,rmSync} from 'node:fs';
// @ts-ignore
import {tmpdir} from 'node:os';
// @ts-ignore
import {join} from 'node:path';
import {extractPdfText} from '../src/pdf-import.js';
import {previewPdfText} from '../src/pdf-import.js';

describe('bounded native PDF text extraction',()=>{
 it('extracts actual text with pdftotext and preserves source hash',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'pdf-ingest-'));
  try {
   const pdf=Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n4 0 obj << /Length 47 >> stream\nBT /F1 18 Tf 30 200 Td (Coffee shop 12.34 USD) Tj ET\nendstream endobj\n5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n','latin1');
   const result=await extractPdfText({filename:'receipt.pdf',mediaType:'application/pdf',data:pdf.toString('base64')},{pdftotext:process.env.PDFTOTEXT??'pdftotext'});
   expect(result.text).toContain('Coffee shop 12.34 USD');expect(result.source.sha256).toMatch(/^[a-f0-9]{64}$/);expect(result.pages).toBe(1);
   let requests=0;
   const preview=await previewPdfText(result,{enabled:true,endpoint:'http://127.0.0.1/chat/completions',model:'local-test',apiKey:'test-only'},async(_url,init)=>{requests++;expect(String(init?.body)).toContain('untrusted');return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({candidates:[{date:'2026-04-03',payee:'Coffee shop',signedAmount:'12.34',currency:'USD'}],questions:[]})}}]}));});
   expect(requests).toBe(1);expect(preview.candidates[0].amountMinor).toBe(1234);expect(preview.candidates[0].source.sha256).toBe(result.source.sha256);
  } finally {rmSync(dir,{recursive:true,force:true});}
 });
 it('rejects malformed input and explicit unsupported no-text PDFs',async()=>{
  await expect(extractPdfText({filename:'x.pdf',mediaType:'application/pdf',data:Buffer.from('bad').toString('base64')})).rejects.toThrow(/PDF header/);
  const blank=Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
  await expect(extractPdfText({filename:'blank.pdf',mediaType:'application/pdf',data:blank.toString('base64')})).rejects.toThrow(/scanned or image-only.*direct-vision/i);
 });
 it('does not call a provider when disabled and malformed input never reaches one',async()=>{
  let calls=0;const fetcher=async()=>{calls++;throw Error('unexpected provider request');};
  const result={text:'native statement text',source:{sha256:'a'.repeat(64)},label:'pdf-text-assisted-not-reconciled'};
  expect((await previewPdfText(result,{enabled:false},fetcher)).configured).toBe(false);
  await expect(previewPdfText({...result,text:42},{enabled:true,endpoint:'http://127.0.0.1/chat/completions',model:'m',apiKey:'k'},fetcher)).rejects.toThrow();
  expect(calls).toBe(0);
 });
});
