import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import * as X from "xlsx";
import { deflateRawSync } from "node:zlib";
import sharp from "sharp";
import type { SessionUser, RegistrationDataGrant } from "@/lib/auth/session";
import { awardImportInput, awardDate, awardMemberChangeInput, awardPatchInput, awardPageQuery, escapeOfficialAwardLike, OFFICIAL_AWARD_HTTP } from "@/lib/contracts/official-awards";
import { assertCanReadOfficialAwards, assertCanManageOfficialAwards, getOfficialAwardsCapabilities } from "@/server/permissions/official-awards-permissions";
import { awardStudentNoHmac, encryptAwardSource, decryptAwardSource } from "@/lib/security/official-awards";
import { inspectAwardArchive, parseAwardDelimited, parseOfficialAwardImport, previewOfficialAwardImport, redactedAwardFields, validateAwardFile } from "@/server/services/official-awards-import-service";
import { awardCandidateConflicts, awardRevisionCandidates, awardSnapshot, normalizeAwardMatch, validateAwardGroups } from "@/lib/server/official-awards-resolution";

const competitionId = randomUUID();
const input = (extra: object = {}) => awardImportInput.parse({ competitionId, sourceKind: "paste", sourceLabel: "合成名单", rowLayout: "member_per_row", text: "张甲\n李乙", ...extra });
const grant = (role: string, scopeType: string, cid: string | null = null): RegistrationDataGrant => ({ id: randomUUID(), role, scopeType, competitionId: cid, clubSlug: null, expiresAt: null, revokedAt: null });
const actor = (grants: RegistrationDataGrant[], source: SessionUser["source"] = "authjs") => ({ id: randomUUID(), source, registrationGrants: grants });

test("resolution uses revision positions, deduplicates the applicant leader and never treats teachers as students", () => {
  const registration = { id: randomUUID(), applicantUserId: randomUUID() };
  const source = { name: "张甲", userId: registration.applicantUserId, college: "报名学院" };
  const result = awardRevisionCandidates(registration, { revisionNo: 2, applicantSnapshotJson: source, teamSnapshotJson: [{ ...source, isLeader: true }, { name: "未注册队员" }, { name: "老师", memberRole: "advisor" }], payloadSnapshotJson: { advisors: [{ name: "老师甲" }, { name: "老师乙" }] } });
  assert.deepEqual(result.students.map(v => [v.memberKind, v.memberPosition]), [["applicant", 0], ["team_member", 1]]);
  assert.equal(result.advisors.length, 2);
  assert.equal(normalizeAwardMatch(" Ａ  张甲 "), "A 张甲");
  assert.deepEqual(awardCandidateConflicts({ officialName: "同名", studentNo: "0001" }, { ...result.students[0], studentNo: "001" }), ["NAME_CONFLICT", "STUDENT_NO_CONFLICT"]);
  assert.deepEqual(awardSnapshot({ officialName: "张甲", college: "官方学院", major: null }, { officialName: "张甲", college: "官方学院" }, result.students[0]).snapshotSourcesJson, { school: "unknown", college: "official", major: "unknown", grade: "unknown" });
});

test("commit groups cover the exact selected rows and cannot split a member group or infer teams", () => {
  const rows = [{ id: "a", groupKey: "G" }, { id: "b", groupKey: "G" }];
  assert.throws(() => validateAwardGroups(["a"], [{ kind: "team", rowIds: ["a"] }], rows, "member_per_row"), { code: "INCOMPLETE_GROUP" });
  assert.throws(() => validateAwardGroups(["a", "b"], [{ kind: "team", rowIds: ["a", "a"] }], rows, "member_per_row"), { code: "INVALID_GROUPING" });
  assert.throws(() => validateAwardGroups(["a", "b"], [{ kind: "team", rowIds: ["a", "b"] }], rows, "award_per_row"), { code: "INVALID_GROUPING" });
  validateAwardGroups(["a", "b"], [{ kind: "team", rowIds: ["a", "b"] }], rows, "member_per_row");
});

test("a leader different from the applicant remains a selectable student at its revision position", () => {
  const registration = { id: randomUUID(), applicantUserId: randomUUID() };
  const result = awardRevisionCandidates(registration, { revisionNo: 1,
    applicantSnapshotJson: { name: "联系人", studentNo: "0001", userId: registration.applicantUserId },
    teamSnapshotJson: [{ name: "真正队长", studentNo: "0002", isLeader: true }, { name: "联系人", studentNo: "0001", isLeader: true }], payloadSnapshotJson: {} });
  assert.deepEqual(result.students.map(v => [v.name, v.memberKind, v.memberPosition]), [["联系人", "applicant", 0], ["真正队长", "team_member", 0]]);
});
function workbook(sheets: Record<string, unknown[][]>, formula = false) {
  const book = X.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    const sheet = X.utils.aoa_to_sheet(rows);
    if (formula) sheet.A2 = { t: "n", v: 2, f: "1+1" };
    X.utils.book_append_sheet(book, sheet, name);
  }
  return X.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

test("official awards authorize role and scope from the same current raw grant", () => {
  for (const role of ["super_admin", "business_admin"]) assert.ok(assertCanManageOfficialAwards(actor([grant(role, "global")]), competitionId));
  for (const role of ["competition_admin", "business_admin"]) assert.ok(assertCanReadOfficialAwards(actor([grant(role, "competition", competitionId)]), competitionId));
  for (const role of ["content_editor", "temporary_admin", "analytics_viewer", "supervisor", "security_admin", "club_admin", "student_user"]) {
    assert.throws(() => assertCanReadOfficialAwards(actor([grant(role, "global"), grant("competition_admin", "competition", randomUUID())]), competitionId), { status: 403 });
  }
  for (const g of [{ ...grant("super_admin", "global"), revokedAt: new Date() }, { ...grant("super_admin", "global"), expiresAt: new Date(0) }, grant("competition_admin", "global"), grant("super_admin", "competition", competitionId), { ...grant("business_admin", "global"), clubSlug: "club" }]) assert.throws(() => assertCanReadOfficialAwards(actor([g]), competitionId), { status: 403 });
  for (const source of ["env_fallback", "anonymous"] as const) assert.throws(() => assertCanReadOfficialAwards(actor([grant("super_admin", "global")], source), competitionId), { status: 401 });
  assert.deepEqual(getOfficialAwardsCapabilities(actor([grant("business_admin", "competition", competitionId)])), { canReadOfficialAwards: true, canManageOfficialAwards: true, officialAwardsCompetitionIds: [competitionId] });
  assert.equal(getOfficialAwardsCapabilities(actor([grant("super_admin", "global")])).officialAwardsCompetitionIds, null);
});

test("contracts reject unknown fields, forged identity, bad UUID, pagination, dates and mappings", () => {
  for (const extra of [{ competitionId: "REG-2026-001" }, { sourceKind: "xls" }, { sourceLabel: "x", arbitrary: true }, { columnMapping: [{ column: 0, field: "official_name" }, { column: 1, field: "official_name" }] }, { sourceKind: "reference", text: "" }]) assert.throws(() => input(extra));
  for (const date of ["2026-02-30", "2026-2-01", "1949-12-31", "2201-01-01"]) assert.equal(awardDate.safeParse(date).success, false);
  assert.equal(awardDate.parse("2024-02-29"), "2024-02-29");
  assert.throws(() => awardPageQuery.parse({ limit: 101 }));
  assert.throws(() => awardPageQuery.parse({ cursor: "' OR 1=1 --" }));
  assert.equal(awardPageQuery.parse({ cursor: 5001 }).cursor, 5001); // physical CSV line cursor can exceed data-row count
  assert.throws(() => awardMemberChangeInput.parse({ operation: "create", fields: { officialName: "甲", personId: randomUUID(), verification: "verified" } }));
  assert.throws(() => awardPatchInput.parse({ expectedVersion: 1, reason: "校正", fields: {}, members: [{ operation: "update", fields: { officialName: "甲" } }] }));
  assert.ok(OFFICIAL_AWARD_HTTP.some(([method, path]) => method === "GET" && path === "/api/me/official-awards/export"));
  assert.equal(escapeOfficialAwardLike("100%_\\' OR 1=1 --"), "100\\%\\_\\\\' OR 1=1 --");
});

test("names alone remain incomplete, ungrouped, unclassified and unverified drafts", async () => {
  const rows = await parseOfficialAwardImport(input());
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(r => r.fields.officialName), ["张甲", "李乙"]);
  for (const row of rows) {
    assert.equal(row.groupKey, null); assert.equal(row.fields.awardKind, undefined); assert.equal(row.fields.awardYear, undefined);
    assert.equal(row.fields.levelCode, "unclassified"); assert.ok(row.warnings.includes("GROUP_KEY_REQUIRED"));
  }
});

test("CSV handles BOM, CRLF, quoted multiline names, escaped quotes, empty rows and leading zeros", async () => {
  const bytes = Buffer.from('\uFEFF姓名,学号,等级\r\n"张,甲",00123,金奖\r\n"李""乙",00001,二等奖\r\n,,\r\n');
  const rows = await parseOfficialAwardImport(input({ sourceKind: "csv", text: undefined }), bytes);
  assert.equal(rows[0].fields.officialName, "张,甲"); assert.equal(rows[0].fields.studentNo, "00123");
  assert.equal(rows[0].fields.levelCode, "unclassified"); assert.equal(rows[1].fields.officialName, '李"乙');
  assert.ok(rows[2].errors.includes("EMPTY_ROW")); assert.ok(rows[0].raw.includes("00123"));
  assert.deepEqual(parseAwardDelimited('"张\n甲",x\r\n', ",")[0].cells, ["张\n甲", "x"]);
  assert.throws(() => parseAwardDelimited('"甲"broken,x', ","), { code: "INVALID_CSV" });
});

test("TSV Chinese aliases and explicit columns are mapped without guessing team membership", async () => {
  const rows = await parseOfficialAwardImport(input({ text: "姓名\t组号\t团队名称\t指导老师\n张甲\tG1\t合成团队\t王老师;李老师\n李乙\tG1\t合成团队\t王老师;李老师" }));
  assert.deepEqual(rows.map(r => r.groupKey), ["G1", "G1"]);
  assert.deepEqual(rows[0].fields.advisorNames, ["王老师", "李老师"]);
  assert.equal(rows[0].fields.awardKind, undefined);
  const mapped = await parseOfficialAwardImport(input({ text: "00123\t张甲", hasHeader: false, columnMapping: [{ column: 1, field: "official_name" }, { column: 0, field: "student_no" }] }));
  assert.equal(mapped[0].fields.studentNo, "00123");
});

test("preview requires an explicit choice of duplicate columns and pages masked rows by source line", async () => {
  const text = ["姓名\t姓名\t学号", ...Array.from({ length: 101 }, (_, i) => `忽略\t合成${i}\t001234567`)].join("\n");
  const mapping = await previewOfficialAwardImport(input({ text }), undefined, 0);
  assert.deepEqual(mapping.columns, ["姓名", "姓名", "学号"]);
  assert.deepEqual(mapping.columnMapping, [{ column: 2, field: "student_no" }]);
  assert.deepEqual(mapping.rows, []);
  const selected = input({ text, columnMapping: [{ column: 1, field: "official_name" }, ...mapping.columnMapping] });
  const first = await previewOfficialAwardImport(selected, undefined, 0);
  assert.equal(first.total, 101);
  assert.equal(first.rows.length, 100);
  assert.equal(first.nextCursor, 101);
  assert.ok(!JSON.stringify(first).includes("001234567"));
  const last = await previewOfficialAwardImport(selected, undefined, first.nextCursor);
  assert.equal(last.nextCursor, null);
  assert.deepEqual(last.rows.map(row => [row.rowNo, row.fields.officialName]), [[102, "合成100"]]);
  assert.match(last.rows[0].fields.studentNoMasked!, /\*/);
});

test("duplicate/unknown headers and malformed encoding fail explicitly", async () => {
  for (const csv of ["姓名,姓名\n甲,乙", "姓名,official_name\n甲,乙", "姓名,unknown\n甲,x"]) await assert.rejects(parseOfficialAwardImport(input({ sourceKind: "csv", text: undefined }), Buffer.from(csv)));
  await assert.rejects(parseOfficialAwardImport(input({ sourceKind: "csv", text: undefined }), Buffer.from([0xff, 0xfe, 0x61])), { code: "INVALID_ENCODING" });
  const gb = Buffer.from([0xd0, 0xd5, 0xc3, 0xfb, 10, 0xd5, 0xc5, 0xbc, 0xd7]);
  assert.equal((await parseOfficialAwardImport(input({ sourceKind: "csv", text: undefined, encoding: "gb18030" }), gb))[0].fields.officialName, "张甲");
});

test("default conflicts and bad dates are visible; duplicate rows are retained", async () => {
  const csv = Buffer.from("姓名,获奖年度,获奖日期\n张甲,2025,2026-02-30\n张甲,2025,2026-02-30");
  const rows = await parseOfficialAwardImport(input({ sourceKind: "csv", text: undefined, defaults: { awardYear: 2026 } }), csv);
  assert.ok(rows[0].errors.includes("DEFAULT_CONFLICT_awardYear")); assert.ok(rows[0].errors.includes("INVALID_AWARD_DATE"));
  assert.equal(rows[0].fields.awardYear, 2025); assert.ok(rows[1].warnings.includes("DUPLICATE_ROW"));
  const resolved = await parseOfficialAwardImport(input({ sourceKind: "csv", text: undefined, defaults: { awardYear: 2026 }, conflictRules: { award_year: "default" } }), csv);
  assert.equal(resolved[0].fields.awardYear, 2026);
});

test("manual team has explicit students and advisors; masked persistence retains encrypted source separately", async () => {
  process.env.OFFICIAL_AWARDS_ENCRYPTION_KEY = "a".repeat(64);
  const rows = await parseOfficialAwardImport(input({ sourceKind: "manual", text: undefined, rowLayout: "award_per_row", rows: [{ awardKind: "team", teamName: "合成团队", recipients: [{ officialName: "张甲", studentNo: "0000123456" }, { officialName: "李乙" }], advisorNames: ["王老师", "赵老师"] }] }));
  assert.equal(rows[0].fields.recipients?.length, 2); assert.equal(rows[0].fields.advisorNames?.length, 2);
  const encrypted = encryptAwardSource(rows[0].raw);
  assert.equal(decryptAwardSource(encrypted), rows[0].raw); assert.ok(!encrypted.includes("0000123456"));
  assert.ok(!JSON.stringify(redactedAwardFields(rows[0].fields)).includes("0000123456"));
  assert.notEqual(awardStudentNoHmac("A", "001"), awardStudentNoHmac("B", "001"));
  delete process.env.OFFICIAL_AWARDS_ENCRYPTION_KEY;
  assert.throws(() => encryptAwardSource("x"), { status: 503 });
});

test("award-per-row tables preserve explicit students and teachers without splitting names", async () => {
  const recipients = [{ officialName: "张甲", studentNo: "0000123456" }, { officialName: "李乙" }];
  const cells = [["team_name", "recipients", "advisor_names"], ["合成团队", JSON.stringify(recipients), "王老师;赵老师"]];
  const csv = cells.map(row => row.map(cell => `"${cell.replaceAll('"', '""')}"`).join(",")).join("\r\n");
  for (const [sourceKind, bytes] of [["csv", Buffer.from(csv)], ["xlsx", workbook({ 名单: cells })]] as const) {
    const rows = await parseOfficialAwardImport(input({ sourceKind, text: undefined, rowLayout: "award_per_row" }), bytes);
    assert.deepEqual(rows[0].fields.recipients, recipients);
    assert.deepEqual(rows[0].fields.advisorNames, ["王老师", "赵老师"]);
    assert.deepEqual(rows[0].errors, []);
    const preview = redactedAwardFields(rows[0].fields);
    assert.equal(preview.recipients?.[0].studentNoMasked?.includes("*"), true);
    assert.equal("studentNo" in preview.recipients![0], false);
    assert.equal(awardImportInput.safeParse({ competitionId, sourceKind: "manual", sourceLabel: "x", rowLayout: "award_per_row", rows: [preview] }).success, false);
  }
  const bad = await parseOfficialAwardImport(input({ sourceKind: "csv", text: undefined, rowLayout: "award_per_row" }), Buffer.from('recipients\nnot-json'));
  assert.ok(bad[0].errors.includes("INVALID_RECIPIENTS"));
});

test("XLSX requires explicit sheet selection and rejects formulas with a worker deadline", async () => {
  const bytes = workbook({ 第一页: [["姓名", "学号"], ["张甲", "00123"]], 第二页: [["姓名"], ["李乙"]] });
  const options = input({ sourceKind: "xlsx", text: undefined, sheet: "第一页" });
  const file = new File([new Uint8Array(bytes)], "名单.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  await validateAwardFile(file, options);
  const rows = await parseOfficialAwardImport(options, bytes);
  assert.equal(rows[0].fields.studentNo, "00123");
  await assert.rejects(parseOfficialAwardImport(input({ sourceKind: "xlsx", text: undefined }), bytes), { code: "SHEET_REQUIRED" });
  await assert.rejects(parseOfficialAwardImport(options, workbook({ 第一页: [["姓名"], ["甲"]] }, true)), { code: "UNSAFE_OFFICE_FILE" });
});

test("signature, extension, MIME, damaged ZIP and file/row limits fail closed", async () => {
  const opts = input({ sourceKind: "xlsx", text: undefined });
  for (const file of [new File(["姓名\n甲"], "file.xlsx", { type: "text/csv" }), new File(["not a zip"], "file.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })]) {
    await assert.rejects(async () => { const bytes = await validateAwardFile(file, opts); await parseOfficialAwardImport(opts, bytes); });
  }
  assert.throws(() => inspectAwardArchive(Buffer.from("PK invalid"), "xlsx"));
  await assert.rejects(validateAwardFile(new File([new Uint8Array(5 * 1024 * 1024 + 1)], "x.csv", { type: "text/csv" }), input({ sourceKind: "csv", text: undefined })), { status: 413 });
  await assert.rejects(parseOfficialAwardImport(input({ text: Array(1001).fill("甲").join("\n") })), { status: 413 });
  await assert.rejects(validateAwardFile(new File(["<svg/>"], "x.csv", { type: "text/csv" }), input({ sourceKind: "csv", text: undefined })), { code: "FILE_TYPE_MISMATCH" });
});

test("injection strings are plain draft data; Unicode/raw whitespace are retained without matching identities", async () => {
  const text = "' OR 1=1 --\n'); DROP TABLE official_award; --\n＝Ｃ＋＋ e\u0301 甲";
  const rows = await parseOfficialAwardImport(input({ text }));
  assert.deepEqual(rows.map(r => r.fields.officialName), text.split("\n"));
  assert.deepEqual(rows.map(r => r.raw), text.split("\n"));
  assert.equal(rows[0].fields.awardKind, undefined);
});

test("reference requires transcription and validates actual PDF/PNG bytes without extracting awards", async () => {
  const options = input({ sourceKind: "reference", text: "合成姓名" });
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "white" } }).png().toBuffer();
  await validateAwardFile(new File([new Uint8Array(png)], "source.png", { type: "image/png" }), options);
  const rows = await parseOfficialAwardImport(options, png);
  assert.equal(rows[0].fields.officialName, "合成姓名");
  await assert.rejects(validateAwardFile(new File([new Uint8Array(png)], "source.pdf", { type: "application/pdf" }), options), { code: "FILE_TYPE_MISMATCH" });
  await assert.rejects(validateAwardFile(new File([new Uint8Array(png.subarray(0, 20))], "source.png", { type: "image/png" }), options));
  const doc = X.CFB.utils.cfb_new();
  X.CFB.utils.cfb_add(doc, "[Content_Types].xml", Buffer.from('<Types><Override ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'));
  X.CFB.utils.cfb_add(doc, "word/document.xml", Buffer.from('<document><body><p>合成参考</p></body></document>'));
  X.CFB.utils.cfb_del(doc, "\u0001Sh33tJ5");
  const docx = Buffer.from(X.CFB.write(doc, { type: "buffer", fileType: "zip" }));
  await validateAwardFile(new File([new Uint8Array(docx)], "source.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }), options);
  await validateAwardFile(new File(["%PDF-1.4\n1 0 obj<</Type /Catalog>>endobj\n%%EOF\n"], "source.pdf", { type: "application/pdf" }), options);
});

test("XLSX worker processing deadline terminates parsing", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = parseOfficialAwardImport(input({ sourceKind: "xlsx", text: undefined }), workbook({ 数据: [["姓名"], ["甲"]] }));
  t.mock.timers.tick(2001);
  await assert.rejects(pending, { code: "PARSER_TIMEOUT", status: 413 });
});

test("hostile ZIP expansion, macros, external links and XML entities are rejected before workbook parsing", () => {
  function zip(name: string, raw: Buffer) {
    const compressed = deflateRawSync(raw), filename = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(8,8); local.writeUInt32LE(compressed.length,18); local.writeUInt32LE(raw.length,22); local.writeUInt16LE(filename.length,26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(8,10); central.writeUInt32LE(compressed.length,20); central.writeUInt32LE(raw.length,24); central.writeUInt16LE(filename.length,28);
    const offset = local.length+filename.length+compressed.length;
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1,8); end.writeUInt16LE(1,10); end.writeUInt32LE(central.length+filename.length,12); end.writeUInt32LE(offset,16);
    // CRC is immaterial for the bomb: expansion must be rejected before inflation/allocation.
    return Buffer.concat([local,filename,compressed,central,filename,end]);
  }
  assert.throws(() => inspectAwardArchive(zip('xl/worksheets/sheet1.xml', Buffer.alloc(21*1024*1024,65)), 'xlsx'), { code:'ARCHIVE_LIMIT', status:413 });
  for (const [name, text] of [['xl/vbaProject.bin','macro'],['xl/externalLinks/externalLink1.xml','<x/>'],['xl/worksheets/sheet1.xml','<!DOCTYPE x [<!ENTITY y SYSTEM "file:///private">]><x>&y;</x>']]) {
    const container = X.CFB.utils.cfb_new(); X.CFB.utils.cfb_add(container,name,Buffer.from(text));
    X.CFB.utils.cfb_del(container, "\u0001Sh33tJ5");
    assert.throws(() => inspectAwardArchive(Buffer.from(X.CFB.write(container,{type:'buffer',fileType:'zip'})), 'xlsx'), { code: 'UNSAFE_OFFICE_FILE' });
  }
});
