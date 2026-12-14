import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { Context } from 'hono';
import { config, dataDir } from './config.ts';
import { AppError, type ErrorCode } from './errors.ts';

// Stand-in for S3. Same key layout (tenant first), files kept in .data/files.
const root = resolve(dataDir, 'files');
const at = (key: string) => {
  const p = resolve(root, key);
  if (!p.startsWith(root + sep)) throw new Error('Bad file key');
  return p;
};
export const readStored = (key: string) => readFile(at(key));
export const deleteStored = (key: string) => rm(at(key), { force: true });

const TYPES: Record<string, string> = {
  pdf: 'application/pdf', txt: 'text/plain', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const startsWith = (b: Buffer, ext: string) =>
  ext === 'pdf' ? b.subarray(0, 5).toString() === '%PDF-'
    : ext === 'docx' ? b.subarray(0, 2).toString() === 'PK'
      : ext === 'png' ? b.subarray(1, 4).toString() === 'PNG'
        : ext === 'jpg' || ext === 'jpeg' ? b[0] === 0xff && b[1] === 0xd8
          : !b.includes(0);

export interface Upload { name: string; ext: string; mime: string; data: Buffer }

/** Reads an uploaded form. It stops at the size limit even when the sender never says how much is coming. */
async function formOf(c: Context, code: ErrorCode): Promise<FormData> {
  const tooBig = () => new AppError(code, 'The file is larger than 10 MB.'), limit = config.maxUploadBytes + 100_000;
  if (Number(c.req.header('content-length') ?? 0) > limit) throw tooBig();
  const reader = c.req.raw.body?.getReader(), parts: Uint8Array<ArrayBuffer>[] = [];
  try {
    for (let size = 0, r; reader && !(r = await reader.read()).done; parts.push(r.value)) if ((size += r.value.length) > limit) throw tooBig();
    return await new Response(new Blob(parts), { headers: { 'content-type': c.req.header('content-type') ?? '' } }).formData();
  } catch (e) {
    throw e instanceof AppError ? e : new AppError(code, 'The file did not arrive complete. Upload it again.');
  }
}

/** Checks size, extension and the first bytes, so a renamed file is refused. */
export async function upload(c: Context, allowed: string[], code: ErrorCode = 'INC_SYS_001'): Promise<Upload> {
  const file = (await formOf(c, code)).get('file');
  if (!(file instanceof File)) throw new AppError(code, 'Choose a file to upload.');
  if (file.size > config.maxUploadBytes) throw new AppError(code, 'The file is larger than 10 MB.');
  const name = file.name.replace(/[^\w.\- ()]/g, '_').slice(-120);
  const ext = name.split('.').pop()!.toLowerCase();
  const data = Buffer.from(await file.arrayBuffer());
  if (!allowed.includes(ext) || !data.length || !startsWith(data, ext)) throw new AppError(code, `Use one of these file types: ${allowed.join(', ')}.`);
  return { name, ext, mime: TYPES[ext], data };
}

export async function store(tenantId: string, folder: string, f: Upload) {
  const key = join(tenantId || 'platform', folder, `${randomUUID()}.${f.ext}`).replaceAll('\\', '/');
  await mkdir(dirname(at(key)), { recursive: true });
  await writeFile(at(key), f.data);
  return key;
}

export async function textOf(f: Upload): Promise<string> {
  try {
    if (f.ext === 'txt') return f.data.toString('utf8').trim();
    if (f.ext === 'docx') return (await (await import('mammoth')).default.extractRawText({ buffer: f.data })).value.trim();
    const { extractText, getDocumentProxy } = await import('unpdf');
    const { text } = await extractText(await getDocumentProxy(new Uint8Array(f.data)), { mergePages: true });
    return text.trim();
  } catch {
    return '';
  }
}

export const send = (c: Context, data: Buffer, name: string, mime: string) =>
  c.body(new Uint8Array(data), 200, {
    'content-type': mime, 'content-disposition': `attachment; filename="${name.replace(/["\r\n]/g, '')}"`,
    'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store',
  });

const cell = (v: unknown) => {
  let s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheets running it as a formula
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
export const csv = (head: string[], rows: unknown[][]) => [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], v = '', quoted = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { v += '"'; i++; } else if (ch === '"') quoted = false; else v += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(v.trim()); v = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(v.trim()); v = '';
      if (row.some(Boolean)) rows.push(row);
      row = [];
    } else v += ch;
  }
  row.push(v.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}
