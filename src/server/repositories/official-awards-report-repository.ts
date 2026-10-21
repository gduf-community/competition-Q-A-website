import { createHash, randomUUID } from "node:crypto";
import { asc, eq, sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import type { SessionUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { eventLogs, roleAssignments, users } from "@/lib/db/schema";
import { awardPersonQuery, awardPersonResult, awardPersonalExportQuery, awardSummaryExportQuery, awardSummaryQuery, awardSummaryResult, escapeOfficialAwardLike, OFFICIAL_AWARD_LIMITS, OfficialAwardError } from "@/lib/contracts/official-awards";
import { getOfficialAwardsScope } from "@/server/permissions/official-awards-permissions";
import { neutralizeSpreadsheetCell } from "@/lib/security/spreadsheet";
import * as XLSX from "xlsx";

type Filters = z.infer<typeof awardPersonQuery>;
type Mode = "summary" | "person" | "me";
const countSQL = sql`count(DISTINCT award_id)::int AS "awardCount", count(member_id)::int AS "memberCount",
  count(DISTINCT person_id)::int AS "verifiedPersonCount", count(member_id) FILTER (WHERE person_id IS NULL)::int AS "unverifiedMemberCount"`;

/** All reports use one scoped SQL relation and one repeatable-read snapshot, including the audit. */
export async function readOfficialAwardReport(actor: SessionUser, mode: Mode, rawQuery: unknown, personId?: string, download = false) {
  const query = mode === "summary"
    ? (download ? awardSummaryExportQuery : awardSummaryQuery).parse(rawQuery)
    : (download ? awardPersonalExportQuery : awardPersonQuery).parse(rawQuery);
  const filters = query as Partial<Filters>;
  if (!actor.id || actor.source !== "authjs") throw new OfficialAwardError("AUTH_REQUIRED", 401, "请先登录。");
  return getDb().transaction(async tx => {
    await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
    await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
    const [user] = await tx.select({ status: users.status }).from(users).where(eq(users.id, actor.id!)).for("share");
    if (user?.status !== "active") throw new OfficialAwardError("AUTH_REQUIRED", 401, "账号不可用。");
    const grants = await tx.select().from(roleAssignments).where(eq(roleAssignments.userId, actor.id!)).orderBy(asc(roleAssignments.id)).for("share");
    const scope = getOfficialAwardsScope({ ...actor, registrationGrants: grants });
    const conditions: SQL[] = [sql`a.status = 'confirmed'`];
    if (mode !== "me") {
      if (!scope.grants.length || (filters.competitionId && scope.allowedCompetitionIds && !scope.allowedCompetitionIds.includes(filters.competitionId))) {
        throw new OfficialAwardError("AWARD_SCOPE_DENIED", 403, "无权访问该比赛官方获奖数据。");
      }
      if (scope.allowedCompetitionIds) conditions.push(sql`a.competition_id IN (${sql.join(scope.allowedCompetitionIds.map(id => sql`${id}::uuid`), sql`, `)})`);
    }
    if (filters.competitionId) conditions.push(sql`a.competition_id = ${filters.competitionId}::uuid`);
    if (filters.awardYear !== undefined) conditions.push(sql`a.award_year = ${filters.awardYear}`);
    if (filters.levelCode) conditions.push(sql`a.level_code = ${filters.levelCode}`);
    if (filters.subTrack !== undefined) conditions.push(sql`a.sub_track = ${filters.subTrack}`);
    for (const [value, column] of [[filters.college, sql`m.college_snapshot`], [filters.major, sql`m.major_snapshot`], [filters.grade, sql`m.grade_snapshot`]] as const) {
      if (value !== undefined) conditions.push(value === "unknown" ? sql`NULLIF(btrim(${column}), '') IS NULL` : sql`${column} = ${value}`);
    }
    if (filters.q) {
      const literal = `%${escapeOfficialAwardLike(filters.q)}%`;
      conditions.push(sql`(m.display_name ILIKE ${literal} OR a.award_title_raw ILIKE ${literal} OR c.title ILIKE ${literal})`);
    }
    if (mode === "person") conditions.push(sql`m.person_id = ${personId}::uuid`);
    // Only the server's current Auth.js user ID can select the verified identity. No name matching.
    if (mode === "me") conditions.push(sql`p.user_id = ${actor.id}::uuid AND m.identity_state = 'verified'`);
    const relation = sql`WITH facts AS (
      SELECT a.id AS award_id, a.competition_id, c.title AS competition_title, a.version, a.award_year, a.award_date::text,
        a.sub_track, a.award_kind, a.team_name, a.award_title_raw, a.level_code,
        m.id AS member_id, m.person_id, m.display_name, p.verified_name,
        md5(row_to_json(a)::text) AS award_revision, md5(row_to_json(m)::text) AS member_revision,
        md5(row_to_json(p)::text) AS person_revision,
        NULLIF(btrim(m.college_snapshot), '') AS college, NULLIF(btrim(m.major_snapshot), '') AS major, NULLIF(btrim(m.grade_snapshot), '') AS grade
      FROM official_award a JOIN competition c ON c.id = a.competition_id
      LEFT JOIN official_award_member m ON m.award_id = a.id LEFT JOIN official_award_person p ON p.id = m.person_id
      WHERE ${sql.join(conditions, sql` AND `)}
    )`;
    // Fixed-size, order-independent 128-bit state. IDs participate in each row hash;
    // linked identity changes invalidate the token even when displayed grouping/counts stay identical.
    const stats = (await tx.execute(sql`${relation}, fingerprints AS (SELECT facts.*, md5(row_to_json(facts)::text) AS fingerprint FROM facts)
      SELECT ${countSQL}, min(person_id::text) AS "personId",
      concat(COALESCE(bit_xor(('x' || substr(fingerprint, 1, 16))::bit(64)::bigint), 0), ':',
        COALESCE(bit_xor(('x' || substr(fingerprint, 17, 16))::bit(64)::bigint), 0), ':', count(*)) AS version FROM fingerprints`)).rows[0];
    // Include query and effective scope: two different empty/filtered scopes must not share a version.
    const datasetVersion = createHash("md5").update(JSON.stringify([stats.version, mode, personId ?? null,
      Object.fromEntries(Object.entries(query).filter(([key]) => !["page", "pageSize", "format", "expectedVersion"].includes(key)).sort()),
      mode === "me" ? actor.id : scope.allowedCompetitionIds?.slice().sort() ?? "global"])).digest("hex");
    if ("expectedVersion" in query && query.expectedVersion && query.expectedVersion !== datasetVersion) throw new OfficialAwardError("AWARD_VERSION_CONFLICT", 409, "获奖数据已改变，请刷新后下载。");
    const totals = { awardCount: Number(stats.awardCount), memberCount: Number(stats.memberCount), verifiedPersonCount: Number(stats.verifiedPersonCount), unverifiedMemberCount: Number(stats.unverifiedMemberCount) };
    if (mode === "person" && !totals.memberCount) throw new OfficialAwardError("AWARD_PERSON_NOT_FOUND", 404, "授权范围内没有该人物的获奖记录。");
    if (download && (totals.awardCount > OFFICIAL_AWARD_LIMITS.awardExport || totals.memberCount > OFFICIAL_AWARD_LIMITS.memberExport)) throw new OfficialAwardError("AWARD_EXPORT_LIMIT", 413, "导出超过 500 项奖项或 5000 成员行，请缩窄筛选。");
    const page = "page" in query ? query.page : 1, pageSize = "pageSize" in query ? query.pageSize : OFFICIAL_AWARD_LIMITS.memberExport;
    let report: z.infer<typeof awardSummaryResult> | z.infer<typeof awardPersonResult>;
    if (mode === "summary") {
      const dimension = (query as z.infer<typeof awardSummaryQuery>).dimension;
      const keys = { college: sql`jsonb_build_array(college)`, major: sql`jsonb_build_array(college, major)`, grade: sql`jsonb_build_array(grade)`, person: sql`jsonb_build_array(person_id::text)`, year: sql`jsonb_build_array(award_year::text)` };
      const key = keys[dimension];
      const grouped = sql`${relation}, grouped AS (SELECT ${key} AS key, ${countSQL},
        min(verified_name) AS name FROM facts GROUP BY ${key})`;
      const total = Number((await tx.execute(sql`${grouped} SELECT count(*)::int AS n FROM grouped`)).rows[0].n);
      if (download && total > OFFICIAL_AWARD_LIMITS.memberExport) throw new OfficialAwardError("AWARD_EXPORT_LIMIT", 413, "分组超过 5000 行，请缩窄筛选。");
      const items = (await tx.execute(sql`${grouped} SELECT * FROM grouped ORDER BY key::text COLLATE "C" LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`)).rows.map(row => {
        const parts = row.key as (string | null)[];
        return { key: parts, label: dimension === "person" ? String(row.name ?? "未知") : parts.map(part => part ?? "未知").join(" / "), awardCount: Number(row.awardCount), memberCount: Number(row.memberCount), verifiedPersonCount: Number(row.verifiedPersonCount), unverifiedMemberCount: Number(row.unverifiedMemberCount) };
      });
      report = awardSummaryResult.parse({ dimension, totals, total, page, pageSize, datasetVersion, items });
      if (download && items.length !== total) throw new OfficialAwardError("AWARD_EXPORT_LIMIT", 413, "无法完整导出分组，请缩窄筛选。");
    } else {
      const items = (await tx.execute(sql`${relation} SELECT award_id AS "awardId", competition_id AS "competitionId", competition_title AS "competitionTitle", version,
        award_year AS "awardYear", award_date AS "awardDate", sub_track AS "subTrack", award_kind AS "awardKind", team_name AS "teamName", award_title_raw AS "awardTitle", level_code AS "levelCode",
        member_id AS "memberId", display_name AS "displayName", college, major, grade
        FROM facts ORDER BY award_year DESC NULLS LAST, award_id, member_id LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`)).rows;
      report = awardPersonResult.parse({ personId: mode === "person" ? personId : stats.personId ?? null, totals, total: totals.memberCount, page, pageSize, datasetVersion, items });
      if (download && items.length !== totals.memberCount) throw new OfficialAwardError("AWARD_EXPORT_LIMIT", 413, "无法完整导出成员，请缩窄筛选。");
    }
    const requestId = randomUUID();
    await tx.insert(eventLogs).values({ userId: actor.id, eventType: `official_awards.${mode}.${download ? "exported" : "read"}`, targetType: "official_awards", targetId: mode === "person" ? personId : null,
      sourcePage: mode === "me" ? "/api/me/official-awards" : `/api/admin/official-awards/${mode === "summary" ? "summary" : "persons"}`,
      metadataJson: { requestId, actorId: actor.id, grantIds: mode === "me" ? [] : scope.grants.filter(g => !filters.competitionId || g.scopeType === "global" || g.competitionId === filters.competitionId).map(g => g.id),
        competitionId: filters.competitionId ?? null, filterHash: createHash("sha256").update(JSON.stringify(query)).digest("hex"), datasetVersion, format: "format" in query ? query.format : "json", rowCount: report.items.length, outcome: "allowed", policyVersion: "official-awards-report-v1" } });
    return { report, requestId };
  }, { isolationLevel: "repeatable read" });
}

/** Both formats receive identical neutralized text cells, including headings and empty exports. */
export function officialAwardReportFile(report: z.infer<typeof awardSummaryResult> | z.infer<typeof awardPersonResult>, format: "csv" | "xlsx") {
  const summary = "dimension" in report;
  const headers = summary ? ["分组键", "分组", "参与奖项数", "获奖人次", "已核实去重人数", "身份未核实人次"]
    : ["奖项ID", "赛事ID", "赛事", "版本", "获奖年度", "获奖日期", "赛道", "奖种", "团队", "奖项", "等级", "成员ID", "姓名", "学院", "专业", "年级"];
  const values = summary ? report.items.map(row => [JSON.stringify(row.key), row.label, row.awardCount, row.memberCount, row.verifiedPersonCount, row.unverifiedMemberCount])
    : report.items.map(row => [row.awardId, row.competitionId, row.competitionTitle, row.version, row.awardYear, row.awardDate, row.subTrack, row.awardKind, row.teamName, row.awardTitle, row.levelCode, row.memberId, row.displayName, row.college, row.major, row.grade]);
  const cells = [headers, ...values].map(row => row.map(value => neutralizeSpreadsheetCell(String(value ?? ""))));
  if (format === "csv") return Buffer.from("\uFEFF" + cells.map(row => row.map(cell => `"${cell.replace(/"/g, '""')}"`).join(",")).join("\r\n"));
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(cells), "官方获奖");
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
