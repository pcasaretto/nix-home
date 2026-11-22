import { describe, expect, it } from 'vitest';
import { parseCsvImport } from '../src/csv-import.js';

describe('deterministic CSV transaction import', () => {
  it('parses quoted delimiters and exact decimals with explicit mapping', () => {
    const result = parseCsvImport('Date,Description,Amount,Ref\n2026-02-03,"Cafe, Central",12.34,A1\n', {date:'Date', description:'Description', amount:'Amount', reference:'Ref', dateFormat:'YYYY-MM-DD', sign:'positive-expense'});
    expect(result.rows).toMatchObject([{rowId:'A1', description:'Cafe, Central', amountMinor:1234, effectiveDate:'2026-02-03', issues:[]}]);
  });
  it('rejects ambiguous dates and decimal formats instead of guessing', () => {
    const result = parseCsvImport('Date,Description,Amount\n03/04/2026,Cafe,"1,234.56"\n', {date:'Date', description:'Description', amount:'Amount', dateFormat:'YYYY-MM-DD', sign:'positive-expense'});
    expect(result.rows[0].issues.length).toBeGreaterThan(0);
  });
  it('rejects malformed UTF-8 input', () => {
    expect(() => parseCsvImport(new Uint8Array([0xff]), {date:'Date', description:'Description', amount:'Amount', dateFormat:'YYYY-MM-DD', sign:'positive-expense'})).toThrow(/UTF-8/);
  });
});
