import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { Worker } from "node:worker_threads";
import { fileTypeFromBuffer } from "file-type";
import sharp from "sharp";
import type { AwardDraft, AwardField, AwardImportInput } from "@/lib/contracts/official-awards";
import { awardDraftInput, awardFields, OFFICIAL_AWARD_LIMITS as L, OfficialAwardError } from "@/lib/contracts/official-awards";
import { redactedAwardFields } from "@/lib/server/official-awards-resolution";
import type { SessionUser } from "@/lib/auth/session";
import { encryptAwardSource } from "@/lib/security/official-awards";
import { deleteOfficialAwardSource, saveOfficialAwardSource } from "@/lib/storage/official-awards";
import { createOfficialAwardImport, isOfficialAwardSourceReferenced } from "@/server/repositories/official-awards-import-repository";
import { assertCanManageOfficialAwards, assertOfficialAwardWritesEnabled } from "@/server/permissions/official-awards-permissions";

export type ImportRow = { rowNo: number; raw: string; fields: AwardDraft; groupKey: string | null; errors: string[]; warnings: string[] };
const invalid = (code = "INVALID_FORMAT", status: 413 | 422 = 422): never => { throw new OfficialAwardError(code, status, status === 413 ? "导入超出处理限额。" : "导入格式不合法，请核对文件和映射。"); };
export const awardSourceHash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const fieldNames: Record<AwardField, keyof AwardDraft> = { official_name: "officialName", student_no: "studentNo", recipients: "recipients", college: "college", major: "major", grade: "grade", sub_track: "subTrack", team_name: "teamName", group_key: "groupKey", award_title_raw: "awardTitleRaw", level_raw: "levelRaw", award_year: "awardYear", award_date: "awardDate", advisor_names: "advisorNames", external_award_no: "externalAwardNo" };
const chinese: Record<string, AwardField> = { 姓名: "official_name", 获奖姓名: "official_name", 学号: "student_no", 学院: "college", 专业: "major", 年级: "grade", 赛道: "sub_track", 子赛道: "sub_track", 团队名称: "team_name", 组号: "group_key", 奖项: "award_title_raw", 奖项名称: "award_title_raw", 等级: "level_raw", 奖级: "level_raw", 获奖年度: "award_year", 获奖日期: "award_date", 指导老师: "advisor_names", 官方编号: "external_award_no" };

/** RFC4180 quoting, explicit delimiter, original row bytes preserved independently of mapped values. */
export function parseAwardDelimited(text: string, delimiter: "," | "\t") {
  const rows: { cells: string[]; raw: string; rowNo: number }[] = [];
  let cells: string[] = [], cell = "", quoted = false, closed = false, start = 0, line = 1, rowLine = 1;
  const push = (end: number) => {
    cells.push(cell);
    if (cells.length > 32 || rows.length >= L.rows + 100) invalid("ROW_LIMIT", 413);
    rows.push({ cells, raw: text.slice(start, end), rowNo: rowLine });
    cells = []; cell = ""; closed = false;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else { quoted = false; closed = true; } }
      else { cell += ch; if (ch === "\n") line++; }
      continue;
    }
    if (ch === '"') { if (cell || closed) invalid("INVALID_CSV"); quoted = true; }
    else if (ch === delimiter) { cells.push(cell); cell = ""; closed = false; if (cells.length >= 32) invalid("CELL_LIMIT", 413); }
    else if (ch === "\r" || ch === "\n") {
      push(i);
      if (ch === "\r" && text[i + 1] === "\n") i++;
      start = i + 1; rowLine = ++line;
    } else { if (closed) invalid("INVALID_CSV"); cell += ch; }
  }
  if (quoted) invalid("INVALID_CSV");
  if (start < text.length) push(text.length);
  if (rows.reduce((n, r) => n + r.cells.length, 0) > L.cells) invalid("CELL_LIMIT", 413);
  return rows;
}

const crcTable = Array.from({ length: 256 }, (_, i) => { let n = i; for (let j = 0; j < 8; j++) n = (n & 1) ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function crc32(bytes: Buffer) { let c = 0xffffffff; for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** Validate actual central/local records and bounded inflation before handing OOXML to a parser. */
export function inspectAwardArchive(bytes: Buffer, kind: "xlsx" | "docx") {
  const started = performance.now(), entries = new Map<string, Buffer>();
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x04034b50) invalid("INVALID_ZIP");
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557) && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0 || bytes.readUInt32LE(end) !== 0x06054b50 || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length) invalid("INVALID_ZIP");
  const count = bytes.readUInt16LE(end + 10), offset = bytes.readUInt32LE(end + 16), size = bytes.readUInt32LE(end + 12);
  if (bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6) || count !== bytes.readUInt16LE(end + 8) || count > L.archiveEntries || offset + size !== end) invalid("INVALID_ZIP");
  let p = offset, expanded = 0;
  const ranges: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > end || bytes.readUInt32LE(p) !== 0x02014b50) invalid("INVALID_ZIP");
    const flags = bytes.readUInt16LE(p + 8), method = bytes.readUInt16LE(p + 10), crc = bytes.readUInt32LE(p + 16), compressed = bytes.readUInt32LE(p + 20), length = bytes.readUInt32LE(p + 24);
    const nameLength = bytes.readUInt16LE(p + 28), extra = bytes.readUInt16LE(p + 30), comment = bytes.readUInt16LE(p + 32), local = bytes.readUInt32LE(p + 42);
    const next = p + 46 + nameLength + extra + comment;
    if (next > end || bytes.readUInt16LE(p + 34) || flags & ~0x808 || ![0, 8].includes(method)) invalid("INVALID_ZIP");
    const name = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(p + 46, p + 46 + nameLength));
    if (!/^[A-Za-z0-9_\-./[\]]+$/.test(name) || name.includes("..") || name.startsWith("/") || entries.has(name)) invalid("INVALID_ZIP");
    expanded += length;
    if (expanded > L.expandedBytes || length > 8 * 1024 * 1024 || length > Math.max(1024 * 1024, compressed * 200)) invalid("ARCHIVE_LIMIT", 413);
    if (local + 30 > offset || bytes.readUInt32LE(local) !== 0x04034b50 || bytes.readUInt16LE(local + 6) !== flags || bytes.readUInt16LE(local + 8) !== method) invalid("INVALID_ZIP");
    const localName = bytes.readUInt16LE(local + 26), data = local + 30 + localName + bytes.readUInt16LE(local + 28);
    if (data + compressed > offset || !bytes.subarray(local + 30, local + 30 + localName).equals(Buffer.from(name))) invalid("INVALID_ZIP");
    if (!(flags & 8) && (bytes.readUInt32LE(local + 14) !== crc || bytes.readUInt32LE(local + 18) !== compressed || bytes.readUInt32LE(local + 22) !== length)) invalid("INVALID_ZIP");
    if (ranges.some(([a, b]) => local < b && data + compressed > a)) invalid("INVALID_ZIP");
    ranges.push([local, data + compressed]);
    let content: Buffer = Buffer.alloc(0);
    try { content = method === 0 ? bytes.subarray(data, data + compressed) : inflateRawSync(bytes.subarray(data, data + compressed), { maxOutputLength: Math.max(1, length) }); }
    catch { invalid("INVALID_ZIP"); }
    if (content.length !== length || crc32(content) !== crc) invalid("INVALID_ZIP");
    if (/vba|macro|externallinks|embeddings|activex/i.test(name) || !/\.(xml|rels|png|jpe?g)$|\/$/i.test(name)) invalid("UNSAFE_OFFICE_FILE");
    if (/\.(xml|rels)$/i.test(name)) {
      let xml = "";
      try { xml = new TextDecoder("utf-8", { fatal: true }).decode(content); } catch { invalid("INVALID_XML"); }
      if (/<!|&#|\b(?:TargetMode\s*=\s*["']External|(?:href|src)\s*=\s*["'](?:https?:|file:))|<\s*(?:[\w]+:)?f(?:\s|\/|>)/i.test(xml)) invalid("UNSAFE_OFFICE_FILE");
      let depth = 0, tags = 0;
      for (const tag of xml.matchAll(/<\/?[A-Za-z][^>]*>/g)) {
        if (tag[0].startsWith("</")) depth--; else if (!tag[0].endsWith("/>")) depth++;
        if (depth < 0 || depth > 64 || ++tags > 250_000) invalid("XML_LIMIT", 413);
      }
      if (depth !== 0) invalid("INVALID_XML");
    }
    entries.set(name, content); p = next;
    if (performance.now() - started > L.parseMs) invalid("PARSER_TIMEOUT", 413);
  }
  const contentTypes = entries.get("[Content_Types].xml")?.toString("utf8") ?? "";
  if (p !== end || !contentTypes.includes(kind === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml") || !entries.has(kind === "xlsx" ? "xl/workbook.xml" : "word/document.xml")) invalid("INVALID_OFFICE_FILE");
  return entries;
}

type SourceInfo = { sheets: string[]; sheet: string | null; columns: string[]; columnMapping: NonNullable<AwardImportInput["columnMapping"]>; total: number };
async function readWorkbook(bytes: Buffer, input: AwardImportInput, info?: SourceInfo): Promise<{ cells: string[]; raw: string; rowNo: number }[]> {
  inspectAwardArchive(bytes, "xlsx");
  // A real worker deadline bounds the existing XLSX parser, including shared-string/range expansion.
  const modulePath = createRequire(path.join(process.cwd(), "package.json")).resolve("xlsx");
  return new Promise((resolve, reject) => {
    const worker = new Worker(`
      const { parentPort, workerData: d } = require('node:worker_threads');
      try {
        const X = require(d.modulePath);
        const book = X.read(Buffer.from(d.bytes), { type: 'buffer', cellFormula: true, cellHTML: false, cellDates: false, cellNF: true, dense: false });
        if (book.SheetNames.length > 20) throw Error('CELL_LIMIT');
        let cells = 0;
        for (const sheet of Object.values(book.Sheets)) {
          for (const key of Object.keys(sheet)) {
            if (key[0] === '!') continue;
            if (++cells > d.cellLimit) throw Error('CELL_LIMIT');
            const c = sheet[key];
            if (c.f || c.l || c.t === 'e') throw Error('UNSAFE_CELL');
            if (c.t === 'n' && c.z && c.z !== 'General') throw Error('FORMATTED_NUMBER');
          }
        }
        if (!d.sheet && book.SheetNames.length > 1 && d.preview) {
          parentPort.postMessage({ sheets: book.SheetNames, sheet: null, rows: [] });
        } else {
          const name = d.sheet || (book.SheetNames.length === 1 && book.SheetNames[0]);
          if (!book.SheetNames.includes(name)) throw Error('SHEET_REQUIRED');
          const sheet = book.Sheets[name];
          const range = X.utils.decode_range(sheet['!ref'] || 'A1');
          if (range.e.r >= d.rowLimit + 100 || range.e.c >= 32) throw Error('CELL_LIMIT');
          const rows = [];
          for (let r = 0; r <= range.e.r; r++) {
            const row = [];
            for (let c = 0; c <= range.e.c; c++) {
              const v = sheet[X.utils.encode_cell({r,c})];
              row.push(v == null ? '' : v.t === 'n' ? String(v.v) : String(v.v ?? ''));
            }
            rows.push({ cells: row, raw: JSON.stringify(row), rowNo: r + 1 });
          }
          parentPort.postMessage({ rows, sheets: book.SheetNames, sheet: name });
        }
      } catch (e) { parentPort.postMessage({ error: String(e.message) }); }
    `, { eval: true, workerData: { bytes, modulePath, preview: Boolean(info), sheet: input.sheet, rowLimit: L.rows, cellLimit: L.cells }, resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 } });
    const timer = setTimeout(() => { void worker.terminate(); reject(new OfficialAwardError("PARSER_TIMEOUT", 413, "工作簿处理超时。")); }, L.parseMs);
    worker.once("message", result => {
      clearTimeout(timer); void worker.terminate();
      if (result.error) return reject(new OfficialAwardError(["SHEET_REQUIRED", "CELL_LIMIT", "UNSAFE_CELL", "FORMATTED_NUMBER"].includes(result.error) ? result.error : "INVALID_XLSX", result.error === "CELL_LIMIT" ? 413 : 422, "工作簿格式、工作表或单元格不合法。"));
      if (info) { info.sheets = result.sheets; info.sheet = result.sheet; }
      resolve(result.rows);
    });
    worker.once("error", () => { clearTimeout(timer); reject(new OfficialAwardError("INVALID_XLSX", 422, "工作簿无法安全解析。")); });
    worker.once("exit", code => { if (code) { clearTimeout(timer); reject(new OfficialAwardError("INVALID_XLSX", 422, "工作簿处理失败。")); } });
  });
}

export async function validateAwardFile(file: File, input: AwardImportInput) {
  if (file.size === 0) invalid("EMPTY_FILE");
  if (file.size > L.fileBytes) invalid("FILE_LIMIT", 413);
  const bytes = Buffer.from(await file.arrayBuffer());
  const ext = path.extname(file.name).toLowerCase();
  const mime = file.type.toLowerCase();
  if (input.sourceKind === "csv") {
    if (ext !== ".csv" || !["text/csv", "application/csv", "text/plain"].includes(mime) || bytes.includes(0)) invalid("FILE_TYPE_MISMATCH");
    const detected = await fileTypeFromBuffer(bytes).catch(() => undefined);
    if (detected || /^\s*(?:<!doctype|<html|<svg|<\?xml)/i.test(bytes.toString("utf8", 0, 512))) invalid("FILE_TYPE_MISMATCH");
  } else if (input.sourceKind === "xlsx") {
    if (ext !== ".xlsx" || mime !== "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") invalid("FILE_TYPE_MISMATCH");
  } else if (input.sourceKind === "reference") {
    const allowed: Record<string, string> = { ".pdf": "application/pdf", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };
    if (!allowed[ext] || allowed[ext] !== mime) invalid("FILE_TYPE_MISMATCH");
    if (ext === ".docx") inspectAwardArchive(bytes, "docx");
    else {
      const actual = await fileTypeFromBuffer(bytes).catch(() => undefined);
      if (actual?.mime !== mime) invalid("FILE_TYPE_MISMATCH");
      if (ext === ".pdf" && (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-")) || !bytes.subarray(-1024).includes(Buffer.from("%%EOF")))) invalid("INVALID_PDF");
      if (mime.startsWith("image/")) {
        try { await sharp(bytes, { limitInputPixels: 16_000_000, failOn: "error" }).resize(1, 1).png().toBuffer(); }
        catch { invalid("INVALID_IMAGE"); }
      }
    }
  } else invalid("FILE_TYPE_MISMATCH");
  return bytes;
}

export async function previewOfficialAwardImport(input: AwardImportInput, bytes: Buffer | undefined, cursor: number) {
  const info: SourceInfo = { sheets: [], sheet: null, columns: [], columnMapping: [], total: 0 };
  const parsed = await parseOfficialAwardImport(input, bytes, info);
  const remaining = parsed.filter(row => row.rowNo > cursor);
  const rows = remaining.slice(0, L.pageSize).map(({ rowNo, fields, errors, warnings }) => ({ rowNo, fields: redactedAwardFields(fields), errors, warnings }));
  return { ...info, total: parsed.length || info.total, rows, nextCursor: remaining.length > rows.length ? rows[rows.length - 1].rowNo : null };
}

export async function parseOfficialAwardImport(input: AwardImportInput, bytes?: Buffer, info?: SourceInfo): Promise<ImportRow[]> {
  let source: { cells: string[]; raw: string; rowNo: number }[] = [];
  let mappings = input.columnMapping;
  if (input.sourceKind === "manual") {
    return finishRows(input.rows!.map((fields, i) => ({ rowNo: i + 1, raw: JSON.stringify(fields), fields, groupKey: fields.groupKey ?? null, errors: [], warnings: [] })), input);
  }
  if (input.sourceKind === "xlsx") {
    if (!bytes) return invalid();
    source = await readWorkbook(bytes, input, info);
    if (info && !info.sheet) return [];
  }
  else {
    let text = input.text!;
    if (input.sourceKind === "csv") {
      if (!bytes) invalid();
      try { text = new TextDecoder(input.encoding, { fatal: true }).decode(bytes); } catch { invalid("INVALID_ENCODING"); }
    }
    const delimiter = input.delimiter ?? (input.sourceKind === "csv" ? "," : "\t");
    source = parseAwardDelimited(text.replace(/^\uFEFF/, ""), delimiter);
    if (["paste", "reference"].includes(input.sourceKind) && !mappings && source.every(row => row.cells.length === 1)) mappings = [{ column: 0, field: "official_name" }];
  }
  const usesHeader = input.hasHeader && (["csv", "xlsx"].includes(input.sourceKind) || (source[0]?.cells.length ?? 0) > 1);
  if (info) {
    info.total = source.length - (usesHeader ? input.headerRow : 0);
    if (info.total > L.rows) invalid("ROW_LIMIT", 413);
    if (info.total <= 0) invalid("EMPTY_IMPORT");
    info.columns = Array.from({ length: Math.max(...source.map(row => row.cells.length)) }, (_, i) => `第 ${i + 1} 列`);
    info.columnMapping = mappings ?? [];
    if (!usesHeader && !mappings) return [];
  }
  if (!mappings && !usesHeader) invalid("MAPPING_REQUIRED");
  if (usesHeader) {
    const header = source[input.headerRow - 1];
    if (!header) invalid("HEADER_REQUIRED");
    const normalized = header.cells.map(c => c.normalize("NFC").trim());
    if (info) info.columns = info.columns.map((label, i) => normalized[i]?.slice(0, 100).replace(/\d{5,}/g, "***") || label);
    if (info && !mappings) {
      const fields = normalized.map(c => Object.prototype.hasOwnProperty.call(chinese, c) ? chinese[c] : awardFields.find(field => field === c));
      info.columnMapping = fields.flatMap((field, column) => field && fields.indexOf(field) === fields.lastIndexOf(field) ? [{ column, field }] : []);
      if (info.columnMapping.length !== normalized.length || !info.columnMapping.some(m => m.field === "official_name" || m.field === "recipients")) return [];
    }
    if (!mappings && (new Set(normalized).size !== normalized.length || normalized.some(c => !c))) invalid("DUPLICATE_HEADER");
    if (!mappings) {
      mappings = normalized.map((c, column) => ({ column, field: Object.prototype.hasOwnProperty.call(chinese, c) ? chinese[c] : awardFields.find(field => field === c) ?? invalid("UNKNOWN_COLUMN") }));
      if (new Set(mappings.map(m => m.field)).size !== mappings.length) invalid("DUPLICATE_HEADER");
    }
    source = source.slice(input.headerRow);
  }
  if (!mappings?.some(m => m.field === "official_name" || (input.rowLayout === "award_per_row" && m.field === "recipients"))) invalid("NAME_COLUMN_REQUIRED");
  if (input.rowLayout !== "award_per_row" && mappings?.some(m => m.field === "recipients")) invalid("INVALID_RECIPIENT_LAYOUT");
  const rows = source.map(row => {
    const errors: string[] = [], warnings: string[] = [], fields: Record<string, unknown> = {};
    if (!row.cells.some(c => c.trim())) errors.push("EMPTY_ROW");
    for (const mapping of mappings!) {
      const raw = row.cells[mapping.column] ?? "", key = fieldNames[mapping.field];
      if (!raw) continue;
      let value: unknown = raw;
      if (key === "awardYear") { if (!/^\d{4}$/.test(raw)) { errors.push("INVALID_AWARD_YEAR"); continue; } value = Number(raw); }
      if (key === "advisorNames") value = raw.split(";").map(v => v.trim()).filter(Boolean);
      if (key === "recipients") {
        try { value = JSON.parse(raw); } catch { errors.push("INVALID_RECIPIENTS"); continue; }
      }
      const parsed = awardDraftInput.shape[key].safeParse(value);
      if (!parsed.success) errors.push(`INVALID_${mapping.field.toUpperCase()}`);
      else fields[key] = parsed.data;
    }
    return { rowNo: row.rowNo, raw: row.raw, fields: fields as AwardDraft, groupKey: null, errors, warnings };
  });
  return finishRows(rows, input);
}

function finishRows(rows: ImportRow[], input: AwardImportInput) {
  if (!rows.length) invalid("EMPTY_IMPORT");
  if (rows.length > L.rows) invalid("ROW_LIMIT", 413);
  if (rows.reduce((n, r) => n + Object.keys(r.fields).length + (r.fields.recipients ?? []).reduce((m, v) => m + Object.keys(v).length, 0), 0) > L.cells) invalid("CELL_LIMIT", 413);
  const seen = new Set<string>();
  for (const row of rows) {
    row.fields = { ...row.fields };
    for (const [key, value] of Object.entries(input.defaults ?? {})) {
      const name = key as keyof AwardDraft;
      if (row.fields[name] !== undefined && JSON.stringify(row.fields[name]) !== JSON.stringify(value)) {
        const field = Object.entries(fieldNames).find(([, v]) => v === key)?.[0] as AwardField | undefined;
        const rule = field && input.conflictRules?.[field];
        if (!rule) row.errors.push(`DEFAULT_CONFLICT_${key}`);
        else if (rule === "default") Object.assign(row.fields, { [key]: value });
      } else Object.assign(row.fields, { [key]: value });
    }
    if (!row.fields.officialName?.trim() && !row.fields.recipients?.length) row.errors.push("OFFICIAL_NAME_REQUIRED");
    row.groupKey = row.fields.groupKey ?? null;
    if (input.rowLayout === "member_per_row" && !row.groupKey?.trim()) row.warnings.push("GROUP_KEY_REQUIRED");
    if (!row.fields.awardKind) row.warnings.push("AWARD_KIND_REQUIRED");
    if (!row.fields.awardYear) row.warnings.push("AWARD_YEAR_UNKNOWN");
    if (!row.fields.levelCode) row.fields.levelCode = "unclassified";
    if (row.fields.levelCode === "unclassified") row.warnings.push("LEVEL_REVIEW_REQUIRED");
    const hash = awardSourceHash(row.raw);
    if (seen.has(hash)) row.warnings.push("DUPLICATE_ROW");
    seen.add(hash);
  }
  return rows;
}

/** Preview masks cannot be submitted as matching input. */
export { redactedAwardFields } from "@/lib/server/official-awards-resolution";

export async function persistOfficialAwardImport(args: { actor: SessionUser; input: AwardImportInput; idempotencyKey: string; sourceSha256: string; requestSha256: string; sourceBytes: Buffer; importRows: ImportRow[] }) {
  assertCanManageOfficialAwards(args.actor, args.input.competitionId);
  assertOfficialAwardWritesEnabled();
  const importRows = args.importRows.map(row => ({ rowNo: row.rowNo, groupKey: row.groupKey, rawCiphertext: encryptAwardSource(row.raw), parsedJson: { fields: redactedAwardFields(row.fields), fieldsCiphertext: encryptAwardSource(JSON.stringify(row.fields)), errors: row.errors, warnings: row.warnings } }));
  let sourceKey: string | undefined;
  try {
    sourceKey = await saveOfficialAwardSource(randomUUID(), args.sourceBytes);
    const result = await createOfficialAwardImport({ ...args, sourceKey, importRows });
    if (!result.created) { try { await deleteOfficialAwardSource(sourceKey); } catch { console.warn("OFFICIAL_AWARD_SOURCE_CLEANUP_DEFERRED"); } }
    return result;
  } catch (error) {
    // Do not delete on an ambiguous COMMIT outcome unless readback proves the object unreferenced.
    if (sourceKey) { try { if (!await isOfficialAwardSourceReferenced(sourceKey)) await deleteOfficialAwardSource(sourceKey); } catch { console.warn("OFFICIAL_AWARD_SOURCE_CLEANUP_DEFERRED"); } }
    throw error;
  }
}
