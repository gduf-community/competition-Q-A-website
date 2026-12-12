import { sql } from "drizzle-orm";
import type { ParticipationQuery } from "@/lib/admin/participation-query";
import { participationFacts, type ParticipationTx } from "./participation-repository";
import { submittedName } from "./participation-people-repository";

export async function getParticipationRelations(tx: ParticipationTx, ids: string[], query: ParticipationQuery, asOf: string) {
  // people is already unique per competition and verified identity. One account
  // has one platform key. Never include verified school-only keys in these sets.
  const { rows } = await tx.execute<{
    left_id: string; right_id: string; title: string; left_count: number; right_count: number; common: number;
  }>(sql`${participationFacts(ids, query, asOf)},
    members AS MATERIALIZED (SELECT competition_id,user_id FROM people WHERE user_id IS NOT NULL),
    nodes AS (
      SELECT c.id,c.title,count(m.user_id)::int AS n,array_position(${sql.param(ids)}::uuid[],c.id) AS pos
      FROM scoped c LEFT JOIN members m ON m.competition_id=c.id GROUP BY c.id,c.title
    ), shared AS (
      SELECT a.competition_id AS x,b.competition_id AS y,count(*)::int AS n
      FROM members a JOIN members b USING(user_id)
      WHERE a.competition_id<b.competition_id GROUP BY a.competition_id,b.competition_id
    )
    SELECT l.id AS left_id,r.id AS right_id,l.title,l.n AS left_count,r.n AS right_count,
      CASE WHEN l.id=r.id THEN l.n ELSE coalesce(s.n,0) END AS common
    FROM nodes l JOIN nodes r ON l.pos<=r.pos
    LEFT JOIN shared s ON s.x=least(l.id,r.id) AND s.y=greatest(l.id,r.id)
    ORDER BY l.pos,r.pos`);
  const nodes = rows.filter(r => r.left_id === r.right_id)
    .map(r => ({ competitionId: r.left_id, title: r.title, count: r.left_count }));
  const pairs = rows.map(row => {
    const union = row.left_count + row.right_count - row.common;
    return { leftId: row.left_id, rightId: row.right_id, intersection: row.common,
      union, jaccard: union ? row.common / union : null };
  });
  return { nodes, pairs };
}

export async function getParticipationIntersection(tx: ParticipationTx, pair: string[], query: ParticipationQuery, asOf: string) {
  // Keep the same platform-account join, then read the left submission's display
  // fields only for the requested page. The internal slot UUID never leaves SQL.
  const { rows } = await tx.execute<{
    total: number; present: boolean; name: string | null; grade: string; major: string; college: string;
  }>(sql`${participationFacts(pair, query, asOf)},
    matched AS MATERIALIZED (
      SELECT a.id,a.registration_id,a.revision_id,a.source_slot,a.grade,a.major,a.college
      FROM people a JOIN people b ON a.user_id=b.user_id
      WHERE a.user_id IS NOT NULL AND a.competition_id=${pair[0]}::uuid AND b.competition_id=${pair[1]}::uuid
    ), page AS (
      SELECT * FROM matched ORDER BY id LIMIT ${query.pageSize} OFFSET ${(query.page-1)*query.pageSize}
    )
    SELECT n.total,p.id IS NOT NULL AS present,${submittedName} AS name,p.grade,p.major,p.college
    FROM (SELECT count(*)::int AS total FROM matched) n LEFT JOIN page p ON true
    LEFT JOIN registration_revision v ON v.id=p.revision_id AND v.registration_id=p.registration_id
    ORDER BY p.id`);
  const participants = rows.filter(row => row.present).map(({ name, grade, major, college }) => ({ name, grade, major, college }));
  return { participants, total: rows[0].total, page: query.page, pageSize: query.pageSize };
}
