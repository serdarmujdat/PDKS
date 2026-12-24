/**
 * One CSV cell, safe against spreadsheet formula injection (CWE-1236): a value that starts with
 * = + - @ TAB or CR (e.g. a name or e-mail set to =HYPERLINK(...)) is prefixed with ' so Excel /
 * LibreOffice show it as text instead of executing it. Plain numbers (e.g. -5) are left as they are.
 * Values already wrapped in double quotes are unwrapped first; the result is always quoted.
 */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1).replace(/""/g, '"');
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+([.,]\d+)?%?$/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function csvRow(cells: unknown[]): string {
  return cells.map(csvCell).join(';');
}
