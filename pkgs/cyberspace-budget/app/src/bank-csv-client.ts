export type BankAccount = { id: string; name: string; type: 'checking' | 'savings'; closed?: false };
export type BankCategory = { id: string; name: string; archived: boolean; resolved: boolean };
export type BankCsvMapping = {
  date: string; description: string; reference?: string;
  amount?: string; positiveMeans?: 'inflow'; debit?: string; credit?: string;
  dateFormat: 'YYYY-MM-DD'; decimalMark: '.'; delimiter: ',' | ';';
  zeroAmount: 'review'; missingAmount: 'review';
};
export type BankCsvRow = {
  sourceRow: number; raw: Record<string, string>; sourceReference: string | null;
  date: string | null; description: string; amountMinor: number | null;
  direction: 'inflow' | 'outflow' | null; issues: string[];
  candidate: { type: 'income' | 'cash-spend'; effectiveDate: string; account: string; category?: null; amount: number } | null;
  matchCandidates: { eventId: string; kind: string }[]; knownExternalReference: boolean; question: string;
};
export type BankCsvPreview = {
  accountId: string; accountType: string; sourceHash: string; sourceRevision: number;
  globalRevision: number; reconciliationStatus: 'not-reconciled'; rows: BankCsvRow[];
};
export type BankCsvDecision =
  | { sourceRow: number; action: 'income' | 'ignore' }
  | { sourceRow: number; action: 'cash-spend'; category: string }
  | { sourceRow: number; action: 'match-existing'; candidateId: string };
export type BankCsvApplyRequest = {
  csv: string; mapping: BankCsvMapping; expectedRevision: number;
  preview: BankCsvPreview; decisions: BankCsvDecision[]; operationId: string;
};
export class BankCsvHttpError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = 'BankCsvHttpError'; }
}
async function request<T>(token: string, path: string, body: unknown): Promise<T> {
  const response = await fetch(path, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) {
    let message = `Server unavailable (${response.status}).`;
    try { message = (await response.json()).error ?? message; } catch { /* response may not be JSON */ }
    throw new BankCsvHttpError(message, response.status);
  }
  return response.json() as Promise<T>;
}
export const previewBankCsv = (token: string, accountId: string, requestBody: { csv: string; mapping: BankCsvMapping; expectedRevision: number }): Promise<BankCsvPreview> =>
  request(token, `/api/accounts/${encodeURIComponent(accountId)}/import/csv/preview`, requestBody);
export const applyBankCsv = (token: string, accountId: string, requestBody: BankCsvApplyRequest): Promise<unknown> =>
  request(token, `/api/accounts/${encodeURIComponent(accountId)}/import/csv/apply`, requestBody);
