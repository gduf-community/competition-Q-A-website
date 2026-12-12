import { sql } from "drizzle-orm";
import { ParticipationError, type ParticipationQuery } from "@/lib/admin/participation-query";
import type { ParticipationMetadata } from "@/lib/admin/participation-types";
import { getParticipationCompetitions, type ParticipationTx } from "./participation-repository";
import { getParticipationLifecycle, trendFacts } from "./participation-trend";
import { getParticipationDistributions } from "./participation-distribution";

export async function getParticipationComparison(tx: ParticipationTx, ids: string[], query: ParticipationQuery, asOf: string) {
  // A selected episode belongs to one competition. Compare each competition's own current window.
  if (query.episodeId || query.windowVersion) throw new ParticipationError(400, "INVALID_QUERY", "不同比赛不能共用报名窗口。");
  const competitions = await getParticipationCompetitions(tx, ids, query, asOf);
  const curves = await getParticipationLifecycle(tx, ids, query, asOf);
  const distributions = await getParticipationDistributions(tx, ids, query, asOf);
  const { rows } = await tx.execute<{ competition_id: string; complete: boolean; observed: boolean; incomplete: boolean }>(
    sql`${trendFacts(ids, query, asOf)},
      missing AS (SELECT DISTINCT competition_id FROM facts WHERE grade='unknown' OR major='unknown')
      SELECT s.competition_id,s.complete,
        coalesce(s.source='live' AND s.published IS NOT NULL AND s.a<s.b,false) AS observed,
        m.competition_id IS NOT NULL AS incomplete FROM schedules s LEFT JOIN missing m USING (competition_id)`);
  const sources = new Map(rows.map(row => [row.competition_id, row]));
  const byId = new Map(competitions.map(c => [c.competitionId, c]));
  return ids.map(id => {
    const competition = byId.get(id)!;
    const source = sources.get(id)!;
    const coverage: ParticipationMetadata["coverage"] = {
      identity: source.complete ? "complete" : "partial",
      history: source.observed && source.complete ? "complete" : "partial",
      demographics: source.incomplete || !source.complete ? "partial" : "complete",
    };
    return { ...competition, targetAudience: null, eligibility: null, coverage,
      lifecycle: curves.get(id)!, distribution: distributions.get(id)! };
  });
}
