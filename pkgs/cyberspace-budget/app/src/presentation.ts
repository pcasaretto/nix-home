export function registerTitle(row: { payee?: string | null; memo?: string | null; categoryName?: string | null }): string {
  return row.payee?.trim() || row.memo?.trim() || row.categoryName?.trim() || '';
}

export function minorMoney(value: number): string {
  const exact = BigInt(value);
  const absolute = exact < 0n ? -exact : exact;
  return `${exact < 0n ? '−' : '+'}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

export function compareRegisterRows<T extends { date: string; identity: string; tieBreak: string }>(a: T, b: T): number {
  return b.date.localeCompare(a.date) || a.identity.localeCompare(b.identity) || a.tieBreak.localeCompare(b.tieBreak);
}

export function groupRegisterRows<T extends { date: string }>(rows: T[]): { date: string; rows: T[] }[] {
  const groups: { date: string; rows: T[] }[] = [];
  for (const row of rows) {
    const group = groups[groups.length - 1];
    if (group?.date === row.date) group.rows.push(row);
    else groups.push({ date: row.date, rows: [row] });
  }
  return groups;
}
