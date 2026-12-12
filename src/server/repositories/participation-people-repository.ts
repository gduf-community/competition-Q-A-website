import { sql } from "drizzle-orm";
import { participationLimits as limits } from "@/lib/admin/participation-metrics";
import { ParticipationError, type ParticipationQuery } from "@/lib/admin/participation-query";
import { participationFacts, type ParticipationTx } from "./participation-repository";

export interface ParticipantFilter {
  cursor?: string;
  name?: string;
  participantId?: string;
}

type Participant = {
  participantId: string;
  name: string | null;
  grade: string;
  college: string;
  major: string;
  roles: string[];
  statuses: string[];
  teamNames: string[];
  relationCount: number;
  firstSubmittedAt: string;
  platformLinked: boolean;
};

// These two fields are plain text in the immutable submission snapshot. Never
// read protected student numbers, contacts or the applicant's current profile.
export const submittedName = sql`nullif(btrim(CASE WHEN p.source_slot='applicant'
  THEN v.applicant_snapshot_json->>'name'
  ELSE v.team_snapshot_json->(split_part(p.source_slot,':',2)::int)->>'name' END),'')`;
const teamName = sql`nullif(btrim(v.payload_snapshot_json->>'teamName'),'')`;

export async function getParticipants(tx: ParticipationTx, id: string, query: ParticipationQuery,
  asOf: string, filter: ParticipantFilter, exporting = false) {
  const source = participationFacts([id], query, asOf);
  if (query.episodeId) {
    const window = await tx.execute(sql`SELECT 1 FROM competition_registration_window
      WHERE competition_id=${id}::uuid AND episode_id=${query.episodeId}::uuid
        ${query.windowVersion ? sql`AND window_version=${query.windowVersion}` : sql.empty()} LIMIT 1`);
    if (!window.rows.length) throw new ParticipationError(404, "WINDOW_NOT_FOUND", "报名窗口不存在。");
  }
  if (exporting) {
    // Count raw member slots before joining names or deduplicating students.
    const scanned = await tx.execute(sql`${source} SELECT 1 FROM all_facts OFFSET ${limits.maxExportScan} LIMIT 1`);
    if (scanned.rows.length) throw new ParticipationError(413, "SCAN_LIMIT", "原始成员记录超过 10000 行，请缩小范围。");
  }
  const limit = exporting ? limits.maxExportResults : query.pageSize;
  const { rows } = await tx.execute<Participant & { total: number; unresolved: number; valid_cursor: boolean }>(sql`${source},
    matched AS MATERIALIZED (
      SELECT p.id,p.participant_key,${submittedName} AS name,p.grade,p.college,p.major,
        p.first_submitted_at,p.user_id IS NOT NULL AS linked
      FROM people p JOIN registration_revision v ON v.id=p.revision_id AND v.registration_id=p.registration_id
      WHERE true ${filter.name ? sql`AND ${submittedName}=${filter.name}` : sql.empty()}
        ${filter.participantId ? sql`AND p.id=${filter.participantId}::uuid` : sql.empty()}
    ), page AS MATERIALIZED (
      SELECT * FROM matched ${filter.cursor ? sql`WHERE id>${filter.cursor}::uuid` : sql.empty()}
      ORDER BY id LIMIT ${limit + 1}
    ), associations AS (
      SELECT f.participant_key,array_agg(DISTINCT f.member_role::text ORDER BY f.member_role::text) AS roles,
        array_agg(DISTINCT f.status::text ORDER BY f.status::text) AS statuses,
        array_remove(array_agg(DISTINCT ${teamName} ORDER BY ${teamName}),NULL) AS teams,
        count(DISTINCT f.registration_id)::int AS n
      FROM page p JOIN facts f USING (participant_key)
      JOIN registration_revision v ON v.id=f.revision_id AND v.registration_id=f.registration_id
      GROUP BY f.participant_key
    ), totals AS (
      SELECT count(*)::int AS total,${filter.cursor ? sql`coalesce(bool_or(id=${filter.cursor}::uuid),false)` : sql`true`} AS valid_cursor,
        (SELECT count(*)::int FROM all_facts WHERE identity_trust<>'verified' OR participant_key IS NULL) AS unresolved
      FROM matched
    )
    SELECT totals.*,p.id AS "participantId",p.name,p.grade,p.college,p.major,
      p.first_submitted_at AS "firstSubmittedAt",p.linked AS "platformLinked",
      a.roles,a.statuses,a.teams AS "teamNames",a.n AS "relationCount"
    FROM totals LEFT JOIN page p ON true LEFT JOIN associations a USING (participant_key) ORDER BY p.id`);
  const { total, unresolved, valid_cursor } = rows[0];
  if (!valid_cursor) throw new ParticipationError(400, "INVALID_CURSOR", "游标与当前筛选不匹配。");
  if (exporting && total > limit) throw new ParticipationError(413, "RESULT_LIMIT", "导出超过 500 人，请缩小范围。");
  const participants = rows.slice(0, limit).filter(row => row.participantId).map((row): Participant => ({
    participantId: row.participantId, name: row.name, grade: row.grade, major: row.major, college: row.college,
    firstSubmittedAt: new Date(row.firstSubmittedAt).toISOString(), platformLinked: row.platformLinked,
    statuses: row.statuses, roles: row.roles, teamNames: row.teamNames, relationCount: row.relationCount,
  }));
  return { participants, total, unresolvedMemberRecordCount: unresolved,
    nextCursor: rows.length > limit ? participants[limit - 1].participantId : null };
}

export async function getParticipantRelations(tx: ParticipationTx, id: string, query: ParticipationQuery,
  asOf: string, participantId: string, historyIds: string[] | null) {
  // The current competition retains the exact drilldown. Other competitions
  // contribute verified submission history only within the caller's PII scope.
  const { rows } = await tx.execute<{
    competitionId: string; title: string; registrationNo: string; role: string;
    status: string; teamName: string | null; submittedAt: string;
  }>(sql`${participationFacts([id], query, asOf)},
    target AS (SELECT participant_key FROM people WHERE id=${participantId}::uuid),
    relevant AS (
      SELECT f.registration_id,f.revision_id,f.member_role,f.submitted_at
      FROM facts f JOIN target USING (participant_key)
      UNION ALL
      SELECT p.registration_id,p.revision_id,p.member_role,p.submitted_at
      FROM registration_participant p JOIN target USING (participant_key)
      JOIN registration r ON r.id=p.registration_id
      WHERE p.identity_trust='verified' AND p.member_role<>'advisor' AND p.identity_source<>'non-student'
        AND r.competition_id<>${id}::uuid AND p.submitted_at<=${asOf}::timestamptz
        ${historyIds === null ? sql.empty() : sql`AND r.competition_id=ANY(${sql.param(historyIds)}::uuid[])`}
    )
    SELECT c.id AS "competitionId",c.title,r.registration_no AS "registrationNo",
      f.member_role AS role,r.status,${teamName} AS "teamName",min(f.submitted_at) AS "submittedAt"
    FROM relevant f JOIN registration r ON r.id=f.registration_id JOIN competition c ON c.id=r.competition_id
    JOIN registration_revision v ON v.id=f.revision_id AND v.registration_id=r.id
    GROUP BY c.id,c.title,r.registration_no,f.member_role,r.status,${teamName}
    ORDER BY min(f.submitted_at),c.id,r.registration_no,f.member_role,"teamName" LIMIT ${limits.maxExportScan + 1}`);
  if (rows.length > limits.maxExportScan) throw new ParticipationError(413, "HISTORY_LIMIT", "关联记录超过上限。");
  return rows.map(row => ({ ...row, submittedAt: new Date(row.submittedAt).toISOString() }));
}
