import { sql } from "drizzle-orm";
import { participationLimits, participationRate } from "@/lib/admin/participation-metrics";
import { ParticipationError, type ParticipationQuery } from "@/lib/admin/participation-query";
import { participationFacts, type ParticipationTx } from "./participation-repository";

interface Group {
  grade?: string; major?: string; count: number; share: number | null;
  rateNumerator: number; populationCount: number; platformParticipationRate: number | null;
  drilldownFilter: { grade?: string; major?: string };
}

export async function getParticipationDistributions(tx: ParticipationTx, ids: string[], query: ParticipationQuery, asOf: string) {
  const result = new Map<string, { byGrade: Group[]; byMajor: Group[]; joint: Group[] }>();
  for (const id of ids) result.set(id, { byGrade: [], byMajor: [], joint: [] });
  // Group the cohort once. Only the already aggregated denominators are expanded per competition.
  const { rows } = await tx.execute<{
    id: string; grade: string | null; major: string | null; n: number; numerator: number; population: number; total: number;
  }>(sql`${participationFacts(ids, query, asOf)},
    cohort AS (SELECT grade,major,count(*)::int AS population FROM population
      GROUP BY GROUPING SETS ((grade),(major),(grade,major))),
    groups AS (
      SELECT competition_id AS id,grade,major,count(*)::int AS n,0 AS numerator,0 AS population
      FROM people GROUP BY competition_id,GROUPING SETS ((grade),(major),(grade,major))
      UNION ALL
      SELECT p.competition_id,u.grade,u.major,0,count(DISTINCT u.id)::int,0
      FROM people p JOIN population u ON u.id=p.user_id
      GROUP BY p.competition_id,GROUPING SETS ((u.grade),(u.major),(u.grade,u.major))
      UNION ALL
      SELECT c.id,h.grade,h.major,0,0,h.population FROM scoped c CROSS JOIN cohort h
    ), totals AS (SELECT competition_id,count(*)::int AS total FROM people GROUP BY competition_id)
    SELECT g.id,g.grade,g.major,max(g.n) AS n,max(g.numerator) AS numerator,max(g.population) AS population,
      coalesce(max(t.total),0) AS total FROM groups g LEFT JOIN totals t ON t.competition_id=g.id
    GROUP BY g.id,g.grade,g.major ORDER BY g.id,g.grade,g.major LIMIT ${participationLimits.maxGroups * ids.length + 1}`);
  for (const row of rows) {
    const group = result.get(row.id)!;
    if (group.byGrade.length + group.byMajor.length + group.joint.length >= participationLimits.maxGroups) {
      throw new ParticipationError(413, "GROUP_LIMIT", "统计分组超过上限。");
    }
    // NULL is reserved for the rolled-up dimension. Missing academic fields are literal "unknown".
    const filter = { ...(row.grade === null ? {} : { grade: row.grade }), ...(row.major === null ? {} : { major: row.major }) };
    const bucket = row.grade === null ? group.byMajor : row.major === null ? group.byGrade : group.joint;
    bucket.push({ ...filter, count: row.n, share: participationRate(row.n, row.total),
      rateNumerator: row.numerator, populationCount: row.population,
      platformParticipationRate: participationRate(row.numerator, row.population), drilldownFilter: filter });
  }
  return result;
}
