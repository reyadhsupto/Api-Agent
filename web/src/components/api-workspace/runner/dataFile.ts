/**
 * Read a collection runner data file: CSV with a header row, or JSON (an
 * array of objects). Each row is one iteration; its values are available as
 * {{column}} and through ai.iterationData.
 */
import type { RunDataFile } from '@/types/api';

/** Largest data file accepted, in bytes. */
export const DATA_FILE_MAX_BYTES = 1024 * 1024;
/** Most rows (iterations) a data file may have. */
export const DATA_FILE_MAX_ROWS = 1000;

/** A data file that could not be read; the message says where and why. */
export class DataFileError extends Error {
  /** Build the error with a readable message. */
  constructor(message: string) {
    super(message);
    this.name = 'DataFileError';
  }
}

/**
 * Split CSV text into rows of fields (RFC 4180: quoted fields, "" for a quote,
 * CRLF or LF line ends, line breaks inside quotes).
 *
 * @throws DataFileError for a quote that is never closed, or text after a closing quote.
 */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let quoteLine = 1;
  let afterQuote = false;
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
          afterQuote = true;
        }
      } else {
        if (char === '\n') line += 1;
        field += char;
      }
      continue;
    }
    if (char === '"') {
      if (field) throw new DataFileError('Line ' + line + ': a quote can only start a field.');
      quoted = true;
      quoteLine = line;
    } else if (char === ',') {
      row.push(field);
      field = '';
      afterQuote = false;
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      afterQuote = false;
      line += 1;
    } else {
      if (afterQuote) throw new DataFileError('Line ' + line + ': unexpected text after a closing quote.');
      field += char;
    }
  }
  if (quoted) throw new DataFileError('Line ' + quoteLine + ': unclosed quote.');
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim() !== ''));
}

/** Return a CSV file's rows as objects keyed by the header row. */
function fromCsv(text: string): Array<Record<string, string>> {
  const [header, ...body] = parseCsvRows(text);
  if (!header) throw new DataFileError('The CSV file is empty.');
  const columns = header.map((cell) => cell.trim());
  const blank = columns.findIndex((column) => !column);
  if (blank >= 0) throw new DataFileError('Line 1: column ' + (blank + 1) + ' has no name.');
  const duplicate = columns.find((column, index) => columns.indexOf(column) !== index);
  if (duplicate) throw new DataFileError('Line 1: the column "' + duplicate + '" appears twice.');
  return body.map((cells, index) => {
    if (cells.length > columns.length) {
      throw new DataFileError('Row ' + (index + 2) + ' has ' + cells.length + ' values but the header has ' + columns.length + ' columns.');
    }
    return Object.fromEntries(columns.map((column, column_index) => [column, cells[column_index] ?? '']));
  });
}

/** Return a JSON file's rows; values that are not text become JSON text. */
function fromJson(text: string): Array<Record<string, string>> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new DataFileError('The JSON file is not valid: ' + (error instanceof Error ? error.message : String(error)));
  }
  if (!Array.isArray(value)) throw new DataFileError('JSON data must be an array of objects, one per iteration.');
  return value.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new DataFileError('Item ' + (index + 1) + ' of the JSON array is not an object.');
    }
    return Object.fromEntries(Object.entries(item as Record<string, unknown>).map(([key, entry]) => [
      key, typeof entry === 'string' ? entry : entry === null || entry === undefined ? '' : JSON.stringify(entry),
    ]));
  });
}

/**
 * Read data file text.
 *
 * @param name - File name; ".json" (or text starting with "[") is read as JSON, anything else as CSV.
 * @param text - File contents.
 * @returns Columns and rows.
 * @throws DataFileError with a readable message.
 */
export function parseDataFile(name: string, text: string): RunDataFile {
  if (!text.trim()) throw new DataFileError('The file is empty.');
  const json = /\.json$/i.test(name) || /^\s*\[/.test(text);
  const rows = json ? fromJson(text) : fromCsv(text);
  if (!rows.length) throw new DataFileError('The file has no data rows.');
  if (rows.length > DATA_FILE_MAX_ROWS) {
    throw new DataFileError('The file has ' + rows.length + ' rows; the runner takes at most ' + DATA_FILE_MAX_ROWS + '.');
  }
  const columns: string[] = [];
  rows.forEach((row) => Object.keys(row).forEach((key) => { if (!columns.includes(key)) columns.push(key); }));
  return { name, columns, rows, total_rows: rows.length };
}

/**
 * Read a chosen file.
 *
 * @throws DataFileError when it is too large or cannot be parsed.
 */
export async function readDataFile(file: File): Promise<RunDataFile> {
  if (file.size > DATA_FILE_MAX_BYTES) {
    throw new DataFileError('The file is ' + Math.ceil(file.size / 1024) + ' KB; the runner takes files up to 1 MB.');
  }
  return parseDataFile(file.name, await file.text());
}
