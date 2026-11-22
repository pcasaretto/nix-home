import {describe,it,expect} from 'vitest';
import {projectUnified,type UnifiedEvent} from '../src/unified-ledger.js';
const event=(type:'income'|'cash-spend'|'card-purchase',extra:Record<string,unknown>):UnifiedEvent=>({id:'e',type,effectiveDate:'2026-01-01',recordedAt:'2026-01-01T12:00:00Z',account:'a',amount:1,...(type==='income'?{}:{category:type==='cash-spend'?'food':null}),...extra} as UnifiedEvent);
const opening:UnifiedEvent={id:'open',type:'cash-opening',effectiveDate:'2026-01-01',recordedAt:'2026-01-01T11:00:00Z',account:'a',amount:10};
describe('native payee validation',()=>{
 it.each(['income','cash-spend','card-purchase'] as const)('accepts optional payee for %s',type=>{const events=type==='cash-spend'?[opening,event(type,{})]:[event(type,{})];expect(()=>projectUnified(events)).not.toThrow();const withPayee=type==='cash-spend'?[opening,event(type,{payee:'Shop'})]:[event(type,{payee:'Shop'})];expect(()=>projectUnified(withPayee)).not.toThrow();});
 it.each([null,{},'','  ','x'.repeat(501),'bad\nname'])('rejects invalid payee %j',payee=>{expect(()=>projectUnified([event('income',{payee})])).toThrow();});
 it('rejects payee on unsupported event and unknown fields',()=>{expect(()=>projectUnified([{id:'e',type:'cash-opening',effectiveDate:'2026-01-01',recordedAt:'2026-01-01T12:00:00Z',account:'a',amount:0,payee:'Shop'} as any])).toThrow();expect(()=>projectUnified([event('income',{other:true})])).toThrow();});
});
