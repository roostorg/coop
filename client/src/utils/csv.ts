import { parse } from 'csv-parse/browser/esm/sync';
import { stringify } from 'csv-stringify/browser/esm/sync';

/** Bulk uploads accept one or more IDs per line, with optional padding. */
export function parseCsvValues(text: string): string[] {
  const rows = parse(text, {
    bom: true,
    trim: true,
    relax_column_count: true,
    record_delimiter: ['\r\n', '\n', '\r'],
  });
  return rows
    .flat()
    .map((value) => value.trim())
    .filter(Boolean);
}

export function downloadCsv(
  filename: string,
  records: Record<string, unknown>[],
  { columns = [...new Set(records.flatMap(Object.keys))], bom = true } = {},
) {
  // Missing sample fields must stay blank even for keys like "constructor".
  const rows = records.map((record) => ({ __proto__: null, ...record }));
  const contents = stringify(rows, {
    header: true,
    // Treat dotted field names as literal keys, not nested paths.
    columns: columns.map((header) => ({ key: [header], header })),
    bom,
    eof: false,
    quoted: true,
    quoted_empty: true,
    escape_formulas: true,
    // eslint-disable-next-line id-denylist -- csv-stringify requires this key to emit true/false instead of 1/0.
    cast: { boolean: String },
  });
  const blob = new Blob([contents], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
