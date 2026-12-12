import { sql } from "drizzle-orm";
import { searchInMemory, type SearchQuery } from "@/lib/search";
import { searchDeadline, SearchServiceError } from "@/lib/server/search-sql";
import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { normalizeUploadPublicUrl } from "@/lib/storage/public-url";
import {
  AWARD_GRADE_WORDS, AWARD_SCOPE_RANKS, AWARD_SCOPE_WORDS, OTHER_AWARD_RANK,
  awardLevelRanks, awardScopeRank, compareAwardLevels,
  type AwardYearSummaries, type AwardYearCompetitions, type AwardCompetitionCertificates, type AwardUserCertificates,
} from "@/lib/contracts/award-gallery";
import { buildAwardImageSources, listMemberNamesByAwardIds } from "./award-showcase-repository";
import { encodeAwardCursor, parseAwardPage, type AwardCursor } from "./award-gallery-cursor";

function database() {
  // Configuration/query failures are errors, not successful "zero awards" results.
  if (isDemoDataEnabled()) throw new Error("数据库未配置。");
  return getDb();
}
function count(value: string | number) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error("Invalid public award count");
  return parsed;
}
type SummaryRow = { year: number; competitionId: string; competitionTitle: string; certificateCount: string | number };
type LevelRow = SummaryRow & { level: string };

/** Certificates group by their own award year; legacy rows without one fall back to the competition year. */
const awardYear = sql`coalesce(a.award_year, c.competition_year)`;

/**
 * The single normalized level label used by summaries, filters and ordering.
 * Cards and counts merge same-name levels across award scopes; scope only
 * affects ordering.
 */
const normalizedAwardLevel = sql`coalesce(nullif(regexp_replace(a.award_level, '^[[:space:]]+|[[:space:]]+$', '', 'g'), ''), '未标注等级')`;

/** Aggregate in PostgreSQL. A never retrieves certificate images or individual records. */
export async function listAwardYearSummaries(): Promise<AwardYearSummaries> {
  const { rows } = await database().execute<SummaryRow>(sql`
    SELECT ${awardYear} AS year, c.id::text AS "competitionId", c.title AS "competitionTitle",
      count(*)::text AS "certificateCount"
    FROM award_certificate a
    JOIN "user" u ON u.id = a.user_id
    JOIN competition c ON c.id::text = a.competition_id
    WHERE a.status = 'approved'
    GROUP BY ${awardYear}, c.id, c.title
    ORDER BY ${awardYear} DESC, c.title ASC, c.id ASC
  `);
  const years = new Map<number, AwardYearSummaries["years"][number]>();
  const competitionIds = new Set<string>();
  let certificateCount = 0;
  for (const row of rows) {
    const entry = years.get(row.year) ?? { year: row.year, competitionCount: 0, certificateCount: 0, competitions: [] };
    const total = count(row.certificateCount);
    entry.competitions.push({ competitionId: row.competitionId, competitionTitle: row.competitionTitle, certificateCount: total });
    entry.competitionCount++;
    entry.certificateCount += total;
    certificateCount += total;
    years.set(row.year, entry);
    competitionIds.add(row.competitionId);
  }
  return { totals: { yearCount: years.size, competitionCount: competitionIds.size, certificateCount }, years: [...years.values()] };
}

/** Only level aggregates for the requested year. B never retrieves certificate payloads. */
export async function listAwardCompetitionsByYear(year: number): Promise<AwardYearCompetitions | null> {
  const { rows } = await database().execute<LevelRow>(sql`
    SELECT ${awardYear} AS year, c.id::text AS "competitionId", c.title AS "competitionTitle",
      ${normalizedAwardLevel} AS level,
      count(*)::text AS "certificateCount"
    FROM award_certificate a
    JOIN "user" u ON u.id = a.user_id
    JOIN competition c ON c.id::text = a.competition_id
    WHERE a.status = 'approved' AND ${awardYear} = ${year}
    GROUP BY ${awardYear}, c.id, c.title, level
    ORDER BY c.title ASC, c.id ASC
  `);
  if (!rows.length) return null;
  const competitions = new Map<string, AwardYearCompetitions["competitions"][number]>();
  let certificateCount = 0;
  for (const row of rows) {
    const entry = competitions.get(row.competitionId) ?? { competitionId: row.competitionId, competitionTitle: row.competitionTitle, certificateCount: 0, levels: [] };
    const total = count(row.certificateCount);
    entry.levels.push({ level: row.level, certificateCount: total });
    entry.certificateCount += total;
    certificateCount += total;
    competitions.set(row.competitionId, entry);
  }
  return { year, certificateCount, competitionCount: competitions.size, competitions: [...competitions.values()].map(entry => ({ ...entry, levels: entry.levels.sort(compareAwardLevels) })) };
}

type Scope = { year: number; competitionId: string; levels?: string[]; excludeLevels?: string[] };
export async function getAwardCompetitionSummary(input: Scope) {
  const { rows } = await database().execute<LevelRow>(sql`
    SELECT ${awardYear} AS year, c.id::text AS "competitionId", c.title AS "competitionTitle",
      ${normalizedAwardLevel} AS level,
      count(*)::text AS "certificateCount"
    FROM award_certificate a JOIN "user" u ON u.id = a.user_id
    JOIN competition c ON c.id::text = a.competition_id
    WHERE a.status = 'approved' AND ${awardYear} = ${input.year} AND a.competition_id = ${input.competitionId}
    GROUP BY ${awardYear}, c.id, c.title, level
  `);
  if (!rows.length) return null;
  const levels = rows.map(row => ({ level: row.level, certificateCount: count(row.certificateCount) })).sort(compareAwardLevels);
  const selected = input.levels?.length ? new Set(input.levels) : null;
  const excluded = !selected && input.excludeLevels?.length ? new Set(input.excludeLevels) : null;
  return { year: input.year, competitionId: input.competitionId, competitionTitle: rows[0].competitionTitle,
    certificateCount: levels.reduce((sum, row) => sum + row.certificateCount, 0),
    // The full level list stays visible for the filters; paging follows the selected subset.
    filteredCertificateCount: levels.reduce((sum, row) =>
      selected !== null ? (selected.has(row.level) ? sum + row.certificateCount : sum)
        : excluded !== null ? (excluded.has(row.level) ? sum : sum + row.certificateCount)
          : sum + row.certificateCount, 0),
    levels };
}

function levelRank(words: string[]) {
  const cases = words.map((word, rank) => sql`WHEN strpos(normalized.level, ${word}) > 0 THEN ${rank}::int`);
  return sql`CASE ${sql.join(cases, sql` `)} ELSE ${OTHER_AWARD_RANK}::int END`;
}

/**
 * Scope ordering reads the structured `award_scope`; only an empty column falls
 * back to the legacy combined level label. Same-name levels still merge in
 * summaries because counts group by the normalized level alone.
 */
function scopeRank() {
  const cases = AWARD_SCOPE_RANKS.map(([word, rank]) => sql`WHEN btrim(a.award_scope) = ${word} THEN ${rank}::int`);
  return sql`CASE ${sql.join(cases, sql` `)}
    WHEN a.award_scope IS NULL OR btrim(a.award_scope) = '' THEN ${levelRank(AWARD_SCOPE_WORDS)}
    ELSE ${OTHER_AWARD_RANK}::int END`;
}

/** Level is global. Within each level retain the administrator's display order and stable ties. */
function cursorCondition(cursor: AwardCursor | null) {
  if (!cursor) return sql`true`;
  const order = cursor.direction === "after" ? sql`>` : sql`<`;
  const time = cursor.direction === "after" ? sql`<` : sql`>`;
  const [grade] = awardLevelRanks(cursor.level);
  // v2 cursors predate structured scope and can only use the legacy label.
  const scope = cursor.version === 2 || cursor.scope === undefined
    ? awardLevelRanks(cursor.level)[1]
    : awardScopeRank(cursor.scope, cursor.level);
  const fields = sql`(ranks.grade, ranks.scope, normalized.level COLLATE "C", a.display_order)`;
  const boundary = sql`(${grade}::int, ${scope}::int, ${cursor.level}::text COLLATE "C", ${cursor.displayOrder}::int)`;
  return sql`(${fields} ${order} ${boundary}
    OR (${fields} = ${boundary} AND (a.created_at ${time} ${cursor.createdAt}::timestamptz
      OR (a.created_at = ${cursor.createdAt}::timestamptz AND a.id ${order} ${cursor.id}::uuid))))`;
}
type PageRow = { id: string; userName: string | null; competitionTitle: string; awardLevel: string | null; awardScope: string | null; level: string; imageUrl: string; imageThumbUrl: string | null; imageMediumUrl: string | null; imageLargeUrl: string | null; displayOrder: number; createdAt: string };
export async function listAwardsByCompetition(input: Scope & { limit?: string; cursor?: string; page?: string }): Promise<AwardCompetitionCertificates | null> {
  const { limit, cursor, page } = parseAwardPage(input);
  const summary = await getAwardCompetitionSummary(input);
  if (!summary) return null;
  const backwards = cursor?.direction === "before";
  const direction = backwards ? sql`DESC` : sql`ASC`;
  const time = backwards ? sql`ASC` : sql`DESC`;
  const levelFilter = input.levels?.length
    ? sql`AND normalized.level = ANY(${sql.param(input.levels)}::text[])`
    : input.excludeLevels?.length
      ? sql`AND normalized.level <> ALL(${sql.param(input.excludeLevels)}::text[])`
      : sql``;
  const { rows } = await database().execute<PageRow>(sql`
    SELECT a.id::text AS id, u.name AS "userName", a.competition_title AS "competitionTitle",
      a.award_level AS "awardLevel", a.award_scope AS "awardScope",
      coalesce(a.image_thumb_url, a.image_url) AS "imageUrl",
      a.image_thumb_url AS "imageThumbUrl", a.image_url AS "imageMediumUrl", a.image_large_url AS "imageLargeUrl",
      normalized.level,
      a.display_order AS "displayOrder", to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
    FROM award_certificate a JOIN "user" u ON u.id = a.user_id
    JOIN competition c ON c.id::text = a.competition_id
    CROSS JOIN LATERAL (SELECT ${normalizedAwardLevel} AS level) AS normalized
    CROSS JOIN LATERAL (SELECT ${levelRank(AWARD_GRADE_WORDS)} AS grade,
      ${scopeRank()} AS scope) AS ranks
    WHERE a.status = 'approved' AND ${awardYear} = ${input.year} AND a.competition_id = ${input.competitionId}
      ${levelFilter} AND ${cursorCondition(cursor)}
    ORDER BY ranks.grade ${direction}, ranks.scope ${direction}, normalized.level COLLATE "C" ${direction},
      a.display_order ${direction}, a.created_at ${time}, a.id ${direction} LIMIT ${limit + 1}
      OFFSET ${page === null ? 0 : (page - 1) * limit}
  `);
  // The look-ahead record never reaches member or image resolution.
  const selected = rows.slice(0, limit);
  if (backwards) selected.reverse();
  const members = await listMemberNamesByAwardIds(selected.map(row => row.id), { onlyVerified: true });
  const makeCursor = (row: PageRow, direction: AwardCursor["direction"]) => encodeAwardCursor({
    version: 3, year: input.year, competitionId: input.competitionId, direction,
    level: row.level, scope: row.awardScope, displayOrder: row.displayOrder, createdAt: row.createdAt, id: row.id,
  });
  const pageCount = page === null ? null : Math.max(1, Math.ceil(summary.filteredCertificateCount / limit));
  const hasPrevious = backwards ? rows.length > limit : page !== null ? page > 1 : cursor !== null;
  const hasNext = backwards ? cursor !== null : page !== null ? page < pageCount! : rows.length > limit;
  return { ...summary, awards: selected.map(row => ({ id: row.id, userName: row.userName ?? "匿名", memberNames: members.get(row.id) ?? [],
    competitionTitle: row.competitionTitle, awardLevel: row.awardLevel, level: row.level, imageUrl: normalizeUploadPublicUrl(row.imageUrl) ?? row.imageUrl,
    imageSources: buildAwardImageSources({ imageThumbUrl: row.imageThumbUrl, imageUrl: row.imageMediumUrl, imageLargeUrl: row.imageLargeUrl }) })),
    page: { limit, pageNumber: page, pageCount,
      previousCursor: selected.length && hasPrevious ? makeCursor(selected[0], "before") : null,
      nextCursor: selected.length && hasNext ? makeCursor(selected[selected.length - 1], "after") : null,
    } };
}

type UserScope = { userId: string; levels?: string[]; excludeLevels?: string[]; page?: string; limit?: string };
export async function listAwardsByUser(input: UserScope): Promise<AwardUserCertificates | null> {
  const parsedPage = parseAwardPage({
    year: 2000,
    competitionId: "00000000-0000-0000-0000-000000000000",
    limit: input.limit ?? "12",
    page: input.page,
  });
  const limit = parsedPage.limit;
  const page = parsedPage.page ?? 1;
  const levelFilter = input.levels?.length
    ? sql`AND normalized.level = ANY(${sql.param(input.levels)}::text[])`
    : input.excludeLevels?.length
      ? sql`AND normalized.level <> ALL(${sql.param(input.excludeLevels)}::text[])`
      : sql``;

  const [user] = (await database().execute<{ name: string }>(sql`
    SELECT name FROM "user" WHERE id = ${input.userId}::uuid AND status = 'active'
  `)).rows;
  if (!user) return null;

  const summaryRows = (await database().execute<{ level: string; certificateCount: string | number }>(sql`
    SELECT normalized.level AS level, count(*)::text AS "certificateCount"
    FROM award_certificate a
    JOIN "user" u ON u.id = a.user_id
    JOIN competition c ON c.id::text = a.competition_id
    CROSS JOIN LATERAL (SELECT ${normalizedAwardLevel} AS level) AS normalized
    WHERE a.status = 'approved' AND a.user_id = ${input.userId}::uuid
    GROUP BY normalized.level
  `)).rows;
  if (!summaryRows.length) return null;
  const levels = summaryRows
    .map(row => ({ level: row.level, certificateCount: count(row.certificateCount) }))
    .sort(compareAwardLevels);
  const selected = input.levels?.length ? new Set(input.levels) : null;
  const excluded = !selected && input.excludeLevels?.length ? new Set(input.excludeLevels) : null;
  const filteredCertificateCount = levels.reduce((sum, row) =>
    selected !== null ? (selected.has(row.level) ? sum + row.certificateCount : sum)
      : excluded !== null ? (excluded.has(row.level) ? sum : sum + row.certificateCount)
        : sum + row.certificateCount, 0);
  const pageCount = Math.max(1, Math.ceil(filteredCertificateCount / limit));
  if (page > pageCount) return null;

  const { rows } = await database().execute<PageRow>(sql`
    SELECT a.id::text AS id, u.name AS "userName", a.competition_title AS "competitionTitle",
      a.award_level AS "awardLevel", a.award_scope AS "awardScope",
      coalesce(a.image_thumb_url, a.image_url) AS "imageUrl",
      a.image_thumb_url AS "imageThumbUrl", a.image_url AS "imageMediumUrl", a.image_large_url AS "imageLargeUrl",
      normalized.level,
      a.display_order AS "displayOrder", to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
    FROM award_certificate a JOIN "user" u ON u.id = a.user_id
    JOIN competition c ON c.id::text = a.competition_id
    CROSS JOIN LATERAL (SELECT ${normalizedAwardLevel} AS level) AS normalized
    CROSS JOIN LATERAL (SELECT ${levelRank(AWARD_GRADE_WORDS)} AS grade,
      ${scopeRank()} AS scope) AS ranks
    WHERE a.status = 'approved' AND a.user_id = ${input.userId}::uuid
      ${levelFilter}
    ORDER BY ranks.grade ASC, ranks.scope ASC, normalized.level COLLATE "C" ASC,
      a.display_order ASC, a.created_at DESC, a.id ASC
    LIMIT ${limit} OFFSET ${(page - 1) * limit}
  `);
  const members = await listMemberNamesByAwardIds(rows.map(row => row.id), { onlyVerified: true });
  return {
    userId: input.userId,
    userName: user.name,
    certificateCount: levels.reduce((sum, row) => sum + row.certificateCount, 0),
    filteredCertificateCount,
    levels,
    awards: rows.map(row => ({
      id: row.id, userName: row.userName ?? "匿名",
      memberNames: members.get(row.id) ?? [],
      competitionTitle: row.competitionTitle,
      awardLevel: row.awardLevel, level: row.level,
      imageUrl: normalizeUploadPublicUrl(row.imageUrl) ?? row.imageUrl,
      imageSources: buildAwardImageSources({ imageThumbUrl: row.imageThumbUrl, imageUrl: row.imageMediumUrl, imageLargeUrl: row.imageLargeUrl }),
    })),
    page: { limit, pageNumber: page, pageCount },
  };
}

export async function finalizeAwardUserPage(data: AwardUserCertificates): Promise<AwardUserCertificates | null> {
  if (!data.awards.length) return data;
  const rows = (await database().execute<{ id: string }>(sql`
    SELECT a.id::text FROM award_certificate a
    WHERE a.status = 'approved' AND a.user_id = ${data.userId}::uuid
      AND a.id = ANY(${sql.param(data.awards.map(row => row.id))}::uuid[])
  `)).rows;
  const approved = new Set(rows.map(row => row.id));
  return { ...data, awards: data.awards.filter(row => approved.has(row.id)) };
}

/** Final eligibility read after member/asset resolution; never return withdrawn record metadata. */
export async function finalizeAwardCompetitionPage(
  data: AwardCompetitionCertificates,
  selection?: { levels?: string[]; excludeLevels?: string[] },
): Promise<AwardCompetitionCertificates | null> {
  const summary = await getAwardCompetitionSummary({
    year: data.year,
    competitionId: data.competitionId,
    levels: selection?.levels,
    excludeLevels: selection?.excludeLevels,
  });
  if (!summary) return null;
  const ids = data.awards.map(row => row.id);
  const rows = ids.length ? (await database().execute<{ id: string }>(sql`
    SELECT a.id::text FROM award_certificate a JOIN "user" u ON u.id = a.user_id
    JOIN competition c ON c.id::text = a.competition_id
    WHERE a.status = 'approved' AND ${awardYear} = ${data.year} AND a.competition_id = ${data.competitionId}
      AND a.id = ANY(${sql.param(ids)}::uuid[])
  `)).rows : [];
  const approved = new Set(rows.map(row => row.id));
  return { ...summary, awards: data.awards.filter(row => approved.has(row.id)), page: data.page };
}

type AwardSearchRow = {
  id: string; year: number; competitionId: string; competitionTitle: string; currentTitle: string;
  level: string; awardLabel: string; names: string[];
};

/** One public snapshot, without image URLs, private identifiers or review metadata. */
export async function searchPublicAwards(query: SearchQuery, filters: Partial<Scope>) {
  const limit = 20_000;
  const rows = await database().transaction(async tx => {
    await searchDeadline(tx, query)();
    const result = await tx.execute<AwardSearchRow>(sql`
      SELECT a.id::text AS id, ${awardYear} AS year, a.competition_id AS "competitionId",
        a.competition_title AS "competitionTitle", c.title AS "currentTitle", normalized.level,
        coalesce(nullif(btrim(a.award_level_text), ''), concat(nullif(btrim(a.award_scope), '其他'),
          CASE WHEN normalized.level = '其他' THEN '证书' ELSE normalized.level END)) AS "awardLabel",
        coalesce(verified.names, ARRAY[u.name]::text[]) AS names
      FROM award_certificate a JOIN "user" u ON u.id = a.user_id
      JOIN competition c ON c.id::text = a.competition_id
      CROSS JOIN LATERAL (SELECT ${normalizedAwardLevel} AS level) normalized
      LEFT JOIN LATERAL (
        SELECT array_agg(m.name::text ORDER BY acm.created_at, acm.id) AS names
        FROM award_certificate_member acm JOIN "user" m ON m.id = acm.user_id
        WHERE acm.award_certificate_id = a.id AND acm.status = 'verified'
      ) verified ON true
      WHERE a.status = 'approved'
        ${filters.year ? sql`AND ${awardYear} = ${filters.year}` : sql``}
        ${filters.competitionId ? sql`AND a.competition_id = ${filters.competitionId}` : sql``}
        ${filters.levels?.length ? sql`AND normalized.level = ANY(${sql.param(filters.levels)}::text[])` : sql``}
        ${filters.excludeLevels?.length ? sql`AND normalized.level <> ALL(${sql.param(filters.excludeLevels)}::text[])` : sql``}
      ORDER BY year DESC, c.title COLLATE "C", ${levelRank(AWARD_GRADE_WORDS)}, ${scopeRank()},
        normalized.level COLLATE "C", a.display_order, a.created_at DESC, a.id
      LIMIT ${limit + 1}
    `);
    return result.rows;
  }, { accessMode: "read only" });
  if (rows.length > limit) throw new SearchServiceError("SEARCH_NOT_READY", "搜索范围过大，请选择年份或比赛。");
  // Stable database order breaks score ties. Never treat an incomplete page as the full set.
  const order = new Map(rows.map((row, index) => [row.id, index]));
  return searchInMemory({ kind: "complete", items: rows }, query, {
    id: row => row.id, compare: (a, b) => order.get(a.id)! - order.get(b.id)!,
    fields: [
      { key: "competitionTitle", weight: 5, text: row => [row.currentTitle, row.competitionTitle] },
      { key: "award", weight: 3, text: row => [row.awardLabel, row.level] },
      { key: "names", weight: 3, text: row => row.names },
      { key: "year", weight: 1, text: row => query.q === String(row.year) ? query.q : null },
    ],
  });
}
