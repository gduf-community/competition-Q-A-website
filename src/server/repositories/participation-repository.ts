import { createHash } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { participationMetricVersion, type ParticipationCompetition, type ParticipationMetadata } from "@/lib/admin/participation-types";
import { participationStatusScope, participationRate } from "@/lib/admin/participation-metrics";
import { ParticipationError, type ParticipationQuery } from "@/lib/admin/participation-query";

export type ParticipationTx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
const grade = (value: SQL) => sql`coalesce(substring(btrim(${value}) from '^((?:19|20|21)[0-9]{2})(?:级)?$'), 'unknown')`;
const label = (value: SQL) => sql`coalesce(nullif(btrim(${value}), ''), 'unknown')`;
export function participationScope(ids: string[] | null, query: ParticipationQuery) {
  return sql`SELECT c.id,c.title,c.category,c.competition_year,c.registration_mode,c.status,
    c.registration_start_at,c.registration_end_at,c.xmin::text AS version
    FROM competition c WHERE true
    ${ids === null ? sql.empty() : sql`AND c.id=ANY(${sql.param(ids)}::uuid[])`}
    ${query.q ? sql`AND strpos(lower(c.title),lower(${query.q}))>0` : sql.empty()}
    ${query.year ? sql`AND c.competition_year=${query.year}` : sql.empty()}
    ${query.category ? sql`AND c.category=${query.category}` : sql.empty()}
    ${query.competitionStatus ? sql`AND c.status=${query.competitionStatus}` : sql.empty()}
    LIMIT 501`;
}

export function participationFacts(ids: string[] | null, q: ParticipationQuery, asOf: string) {
  const ever = q.countingBasis === "ever-submitted";
  const statuses = participationStatusScope(q.countingBasis, q.registrationStatus);
  return sql`WITH scoped AS MATERIALIZED (${participationScope(ids, q)}),
    population AS MATERIALIZED (
      SELECT u.id, ${grade(sql`u.grade`)} AS grade, ${label(sql`u.major`)} AS major, ${label(sql`u.college`)} AS college
      FROM "user" u WHERE u.analytics_student_kind='student' AND u.status='active' AND u.email_verified IS NOT NULL
        AND EXISTS (SELECT 1 FROM role_assignment a WHERE a.user_id=u.id AND a.role='student_user'
          AND a.scope_type='global' AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at>${asOf}::timestamptz))
    ), records AS MATERIALIZED (
      SELECT r.id,r.competition_id,r.status,r.revision_no,r.submitted_at,r.registration_no,r.applicant_user_id,r.team_id
      FROM scoped c JOIN registration r ON r.competition_id=c.id
      WHERE ${ever ? sql`EXISTS (SELECT 1 FROM registration_revision v WHERE v.registration_id=r.id
        AND v.action_type IN ('submit','resubmit') AND v.created_at<=${asOf}::timestamptz
        ${q.from ? sql`AND v.created_at>=${q.from}::timestamptz` : sql.empty()}
        ${q.to ? sql`AND v.created_at<${q.to}::timestamptz` : sql.empty()})` :
        sql`r.status::text=ANY(${sql.param(statuses)}::text[])
          ${q.from ? sql`AND r.submitted_at>=${q.from}::timestamptz` : sql.empty()}
          ${q.to ? sql`AND r.submitted_at<${q.to}::timestamptz` : sql.empty()}`}
    ), all_facts AS MATERIALIZED (
      SELECT p.*,r.competition_id,r.status,r.revision_no AS current_revision_no,
        ${grade(sql`p.academic_snapshot_json->>'grade'`)} AS grade,
        ${label(sql`p.academic_snapshot_json->>'major'`)} AS major,
        ${label(sql`p.academic_snapshot_json->>'college'`)} AS college
      FROM records r JOIN registration_participant p ON p.registration_id=r.id
      WHERE p.member_role<>'advisor' AND p.identity_source<>'non-student' AND p.submitted_at<=${asOf}::timestamptz
        ${ever ? sql`${q.from ? sql`AND p.submitted_at>=${q.from}::timestamptz` : sql.empty()}
          ${q.to ? sql`AND p.submitted_at<${q.to}::timestamptz` : sql.empty()}` :
        sql`AND p.revision_no=(SELECT max(v.revision_no) FROM registration_revision v
          WHERE v.registration_id=r.id AND v.revision_no<=r.revision_no AND v.action_type IN ('submit','resubmit'))
          AND r.status<>'draft'`}
    ), facts AS (
      SELECT * FROM all_facts WHERE identity_trust='verified' AND participant_key IS NOT NULL
    ), ranked AS (
      SELECT DISTINCT ON (competition_id,participant_key) f.*,submitted_at AS first_submitted_at
      FROM facts f ORDER BY competition_id,participant_key,submitted_at,registration_id,source_slot
    ), people AS (
      SELECT r.* FROM ranked r ${q.populationGroup ? sql`JOIN population u ON u.id=r.user_id` : sql.empty()} WHERE true
      ${q.grade ? sql`AND ${q.populationGroup ? sql`u.grade` : sql`r.grade`}=${q.grade}` : sql.empty()}
      ${q.major ? sql`AND ${q.populationGroup ? sql`u.major` : sql`r.major`}=${q.major}` : sql.empty()}
      ${q.college ? sql`AND ${q.populationGroup ? sql`u.college` : sql`r.college`}=${q.college}` : sql.empty()}
      ${q.firstFrom ? sql`AND first_submitted_at>=${q.firstFrom}::timestamptz` : sql.empty()}
      ${q.firstTo ? sql`AND first_submitted_at<${q.firstTo}::timestamptz` : sql.empty()}
    )`;
}

// Version tokens cover the actual rows visible in this repeatable-read transaction.
// xmin changes even for corrections that retain the original business timestamp.
export async function participationSnapshot(tx: ParticipationTx, ids: string[] | null, q: ParticipationQuery, actorId: string) {
  const { rows: [row] } = await tx.execute<{
    observed: string; selected: number; fingerprint: string; missing: boolean; unresolved: boolean; incomplete: boolean;
  }>(sql`WITH scoped AS MATERIALIZED (${participationScope(ids, q)}),
    regs AS MATERIALIZED (SELECT r.id,r.xmin::text AS version,r.status FROM registration r JOIN scoped c ON c.id=r.competition_id),
    parts AS MATERIALIZED (SELECT p.id,p.xmin::text AS version,p.registration_id,p.revision_id,p.member_role,p.identity_trust,p.identity_source,
      p.academic_snapshot_json AS academic FROM registration_participant p JOIN regs r ON r.id=p.registration_id),
    versions AS (
      SELECT 'c' AS kind,id,version FROM scoped
      UNION ALL SELECT 'r',id,version FROM regs
      UNION ALL SELECT 'p',id,version FROM parts
      UNION ALL SELECT 'w',w.id,w.xmin::text FROM competition_registration_window w JOIN scoped c ON c.id=w.competition_id
      UNION ALL SELECT 'b',b.id,b.xmin::text FROM competition_registration_publication b JOIN scoped c ON c.id=b.competition_id
      UNION ALL SELECT 'v',v.id,v.xmin::text FROM registration_revision v JOIN regs r ON r.id=v.registration_id
      UNION ALL SELECT 'a',a.id,a.xmin::text FROM registration_audit_log a JOIN regs r ON r.id=a.registration_id
      UNION ALL SELECT 'u',u.id,u.xmin::text FROM "user" u WHERE u.analytics_student_kind='student'
      UNION ALL SELECT 'g',a.id,a.xmin::text FROM role_assignment a WHERE a.role='student_user' AND a.revoked_at IS NULL
        AND (a.expires_at IS NULL OR a.expires_at>transaction_timestamp())
    )
    SELECT transaction_timestamp() AS observed,(SELECT count(*)::int FROM scoped) AS selected,
      (SELECT concat(count(*),':',bit_xor(hashtextextended(kind||id::text||':'||version,0))) FROM versions) AS fingerprint,
      EXISTS (SELECT id FROM regs WHERE status<>'draft' EXCEPT SELECT registration_id FROM parts) OR EXISTS (
        SELECT v.id FROM registration_revision v JOIN regs r ON r.id=v.registration_id
          WHERE v.action_type IN ('submit','resubmit') EXCEPT SELECT revision_id FROM parts) AS missing,
      EXISTS (SELECT 1 FROM parts WHERE member_role<>'advisor' AND identity_trust<>'verified' AND identity_source<>'non-student') AS unresolved,
      EXISTS (SELECT 1 FROM parts WHERE identity_trust='verified' AND
        (${grade(sql`academic->>'grade'`)}='unknown' OR ${label(sql`academic->>'major'`)}='unknown')) AS incomplete`);
  if (row.selected > 500) throw new ParticipationError(413, "SCOPE_LIMIT", "请缩小查询范围至 500 场比赛以内。");
  const asOf = new Date(row.observed).toISOString();
  const token = createHash("sha256").update(JSON.stringify([actorId, participationMetricVersion, row.fingerprint])).digest("hex");
  if (q.snapshotToken && q.snapshotToken !== token) throw new ParticipationError(409, "SNAPSHOT_CHANGED", "统计事实已变化，请刷新。");
  const metadata: ParticipationMetadata = {
    metricVersion: participationMetricVersion, timezone: "Asia/Shanghai", asOf, dataThrough: asOf,
    countingBasis: q.countingBasis, statusScope: participationStatusScope(q.countingBasis, q.registrationStatus),
    snapshotToken: token, populationAsOf: asOf, populationBasis: "current-profile", cohort: "active-verified-explicit-student-v1",
    coverage: { identity: row.unresolved || row.missing ? "partial" : "complete", history: row.missing ? "partial" : "complete",
      demographics: row.incomplete || row.missing ? "partial" : "complete" },
    dataStatus: row.missing || row.unresolved || row.incomplete ? "partial" : "complete",
  };
  return { metadata, selected: row.selected };
}

export async function getParticipationCompetitions(tx: ParticipationTx, ids: string[] | null, query: ParticipationQuery, asOf: string) {
  const order = { deadline: sql`w.ends DESC NULLS LAST`, participants: sql`coalesce(s.students,0) DESC`,
    title: sql`c.title ASC`, start: sql`w.starts DESC NULLS LAST` }[query.sort];
  const filterPeople = query.grade || query.major || query.college || query.firstFrom || query.firstTo;
  const { rows } = await tx.execute<{
    id: string; title: string; category: string; competition_year: number; status: string;
    registration_mode: "individual" | "team"; starts: string | null; ends: string | null; published: string | null;
    episode_id: string | null; window_version: number | null; records: number; teams: number | null; students: number; platform: number;
    approved: number; unresolved: number; numerator: number; population: number;
  }>(sql`${participationFacts(ids, query, asOf)},
    by_record AS (SELECT r.competition_id,count(*)::int AS n,
      CASE WHEN count(r.team_id)=count(*) THEN count(DISTINCT r.team_id)::int END AS teams
      FROM records r
      ${filterPeople ? sql`WHERE EXISTS (SELECT 1 FROM facts f JOIN people p USING(competition_id, participant_key)
        WHERE f.registration_id=r.id)` : sql.empty()} GROUP BY r.competition_id),
    approved AS (SELECT DISTINCT f.competition_id,f.participant_key FROM facts f
      WHERE f.status='approved' AND f.revision_no=f.current_revision_no),
    stats AS (SELECT p.competition_id,count(*)::int AS students,count(DISTINCT p.user_id)::int AS platform,
       count(DISTINCT u.id)::int AS numerator,count(a.participant_key)::int AS approved
      FROM people p LEFT JOIN population u ON u.id=p.user_id LEFT JOIN approved a USING(competition_id,participant_key)
      GROUP BY p.competition_id),
    unknowns AS (SELECT competition_id,count(*)::int AS n FROM all_facts WHERE identity_trust<>'verified'
      OR participant_key IS NULL GROUP BY competition_id)
    SELECT c.id,c.title,c.category,c.competition_year,c.status,c.registration_mode,
      w.starts,w.ends,w.episode_id,w.window_version,b.published,coalesce(r.n,0) AS records,CASE WHEN r.n IS NULL THEN 0 ELSE r.teams END AS teams,
      coalesce(s.students,0) AS students,coalesce(s.platform,0) AS platform,
      coalesce(s.approved,0) AS approved,coalesce(x.n,0) AS unresolved,
      coalesce(s.numerator,0) AS numerator,(SELECT count(*)::int FROM population) AS population
    FROM scoped c LEFT JOIN by_record r ON r.competition_id=c.id LEFT JOIN stats s ON s.competition_id=c.id
    LEFT JOIN unknowns x ON x.competition_id=c.id
    LEFT JOIN LATERAL (SELECT min(p.occurred_at) AS published FROM competition_registration_publication p
      WHERE p.competition_id=c.id AND NOT EXISTS (SELECT 1 FROM competition_registration_publication x WHERE x.supersedes_id=p.id)) b ON true
    CROSS JOIN LATERAL (SELECT v.episode_id,v.window_version,
      CASE WHEN v.id IS NULL THEN c.registration_start_at ELSE v.start_at END AS starts,
      CASE WHEN v.id IS NULL THEN c.registration_end_at ELSE v.end_at END AS ends FROM (SELECT 1) seed
      LEFT JOIN LATERAL (SELECT * FROM competition_registration_window v WHERE v.competition_id=c.id
        ${query.episodeId ? sql`AND v.episode_id=${query.episodeId}::uuid` : sql`AND v.effective_to IS NULL`}
        ${query.windowVersion ? sql`AND v.window_version=${query.windowVersion}` : sql.empty()}
        ORDER BY v.window_version DESC LIMIT 1) v ON true) w
    ORDER BY ${order},c.id LIMIT ${query.pageSize} OFFSET ${(query.page-1)*query.pageSize}`);
  return rows.map((r): ParticipationCompetition => {
    if (query.episodeId && !r.episode_id) throw new ParticipationError(404, "WINDOW_NOT_FOUND", "报名窗口不存在。");
    const team = r.registration_mode === "team";
    return {
      competitionId: r.id, title: r.title, category: r.category, competitionYear: r.competition_year,
      competitionStatus: r.status, registrationMode: r.registration_mode,
      registrationStartAt: r.starts ? new Date(r.starts).toISOString() : null, registrationEndAt: r.ends ? new Date(r.ends).toISOString() : null,
      entryPublishedAt: r.published ? new Date(r.published).toISOString() : null, episodeId: r.episode_id, windowVersion: r.window_version,
      counts: { recordCount: r.records, participantCount: r.students, platformParticipantCount: r.platform,
        approvedParticipantCount: r.approved, unresolvedMemberRecordCount: r.unresolved,
        teamRegistrationRecordCount: team ? r.records : 0, teamCount: team ? r.teams : null },
      teamCoverage: !team ? "notApplicable" : r.teams === null ? "partial" : "complete",
      populationCount: r.population, rateNumerator: r.numerator, platformParticipationRate: participationRate(r.numerator, r.population),
    };
  });
}
