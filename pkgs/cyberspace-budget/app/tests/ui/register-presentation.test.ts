import {describe,expect,it} from 'vitest';
import {compareRegisterRows,minorMoney,registerTitle} from '../../src/presentation';

describe('register presentation',()=>{
 it('chooses payee, memo, category, then no title',()=>{
  expect(registerTitle({payee:' Shop ',memo:'note',categoryName:'Food'})).toBe('Shop');
  expect(registerTitle({payee:' ',memo:' note ',categoryName:'Food'})).toBe('note');
  expect(registerTitle({payee:'',memo:' ',categoryName:'Food'})).toBe('Food');
  expect(registerTitle({payee:' ',memo:' ',categoryName:' '})).toBe('');
 });
 it('formats exact signed minor units without float rounding',()=>{
  expect(minorMoney(-1250)).toBe('−12.50');expect(minorMoney(500)).toBe('+5.00');expect(minorMoney(0)).toBe('+0.00');
 });
 it('orders ties deterministically by stable identity and tie break',()=>{
  const rows=[{date:'2026-11-18',identity:'archive:b:2',tieBreak:'2'},{date:'2026-11-18',identity:'native:a',tieBreak:'a'},{date:'2026-11-19',identity:'x',tieBreak:'x'}];
  expect(rows.sort(compareRegisterRows).map(row=>row.identity)).toEqual(['x','archive:b:2','native:a']);
 });
});
