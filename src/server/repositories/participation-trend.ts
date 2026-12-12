import { sql } from "drizzle-orm";
import { participationLimits as limits } from "@/lib/admin/participation-metrics";
import { ParticipationError, type ParticipationQuery } from "@/lib/admin/participation-query";
import { participationFacts, type ParticipationTx } from "./participation-repository";

type LifecyclePoint = { tau: number; count: number; fraction: number | null };

export function trendFacts(ids: string[], q: ParticipationQuery, asOf: string) {
  const history = { ...q, countingBasis: "ever-submitted" as const, registrationStatus: undefined };
  return sql`${participationFacts(ids, history, asOf)},
    schedules AS (
      SELECT c.id AS competition_id,w.episode_id,w.window_version,w.source,
        CASE WHEN w.id IS NULL THEN c.registration_start_at ELSE w.start_at END AS a,
        CASE WHEN w.id IS NULL THEN c.registration_end_at ELSE w.end_at END AS b,
        p.occurred_at AS published,p.source AS publication_source,
        NOT EXISTS (SELECT 1 FROM registration r LEFT JOIN registration_revision v
          ON r.id=v.registration_id AND v.action_type IN ('submit','resubmit')
          WHERE r.competition_id=c.id AND ((r.status<>'draft' AND v.id IS NULL) OR
            (v.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM registration_participant x WHERE x.revision_id=v.id))))
          AND NOT EXISTS (SELECT 1 FROM all_facts f WHERE f.competition_id=c.id AND f.identity_trust<>'verified')
          AS complete
      FROM scoped c LEFT JOIN LATERAL (
        SELECT * FROM competition_registration_window w WHERE w.competition_id=c.id
          ${q.episodeId ? sql`AND w.episode_id=${q.episodeId}::uuid` : sql`AND w.effective_to IS NULL`}
          ${q.windowVersion ? sql`AND w.window_version=${q.windowVersion}` : sql.empty()}
        ORDER BY w.window_version DESC LIMIT 1
      ) w ON true LEFT JOIN LATERAL (
        SELECT occurred_at,source FROM competition_registration_publication p WHERE p.competition_id=c.id
          AND NOT EXISTS (SELECT 1 FROM competition_registration_publication later WHERE later.supersedes_id=p.id)
        ORDER BY occurred_at LIMIT 1
      ) p ON true
    )`;
}

// First reselect a submission inside each episode, then count once at the next
// 1% tick. Include the exact last observed point for an unfinished window.
export async function getParticipationLifecycle(tx: ParticipationTx, ids: string[], q: ParticipationQuery, asOf: string) {
  if (ids.length > limits.maxCompare) throw new ParticipationError(413, "TREND_LIMIT", "比较赛事过多。");
  const through = sql`least(${asOf}::timestamptz,${q.to ?? null}::timestamptz-interval '1 microsecond')`;
  const { rows } = await tx.execute<{ competition_id: string; curve: LifecyclePoint[]; episode_id: string | null }>(sql`
    ${trendFacts(ids, q, asOf)},
    periods AS (
      SELECT s.*,least(1,extract(epoch FROM (${through}-a))/extract(epoch FROM (b-a))) AS progress,
        b<=${asOf}::timestamptz AND source='live' AND complete
        ${q.from ? sql`AND ${q.from}::timestamptz<=a` : sql.empty()}
        ${q.to ? sql`AND ${q.to}::timestamptz>b` : sql.empty()} AS finished
      FROM schedules s WHERE a<b AND a<=${through}
    ), first_inside AS (
      SELECT f.competition_id,f.participant_key,min(f.submitted_at) AS at
      FROM facts f JOIN people p USING(competition_id,participant_key) JOIN periods s USING(competition_id)
      WHERE f.submitted_at BETWEEN s.a AND s.b GROUP BY f.competition_id,f.participant_key
    ), bins AS (
      SELECT competition_id,ceil(100*extract(epoch FROM (at-a))/extract(epoch FROM (b-a)))::int AS tick,
        count(*) AS n FROM first_inside JOIN periods USING(competition_id) GROUP BY 1,2
    ), curve AS (
      SELECT competition_id,least(tick/100.0,progress) AS tau,
        coalesce(sum(n) OVER (PARTITION BY competition_id ORDER BY tick),0)::int AS n,
        CASE WHEN finished THEN sum(n) OVER (PARTITION BY competition_id) END AS final
      FROM periods CROSS JOIN LATERAL generate_series(0,ceil(100*progress)::int) tick
      LEFT JOIN bins USING(competition_id,tick)
    )
    SELECT s.competition_id,s.episode_id,coalesce(jsonb_agg(jsonb_build_object('tau',tau,'count',n,
      'fraction',n/nullif(final,0)) ORDER BY tau) FILTER (WHERE tau IS NOT NULL),'[]') AS curve
    FROM schedules s LEFT JOIN curve USING(competition_id) GROUP BY s.competition_id,s.episode_id`);
  if (q.episodeId && rows.some(r => !r.episode_id)) throw new ParticipationError(404, "WINDOW_NOT_FOUND", "报名窗口不存在。");
  return new Map(rows.map(r => [r.competition_id, r.curve]));
}

type LagGroup = { label: string; sampleSize: number; medianHours: number };
type Daily = { date: string; added: number; cumulative: number; effective: number | null };

export async function getParticipationTrend(tx: ParticipationTx, id: string, q: ParticipationQuery, asOf: string) {
  const group = q.groupBy === "grade" ? sql`grade` : q.groupBy === "major" ? sql`major` : sql`null::text`;
  const { rows: [row] } = await tx.execute<{
    a: string | null; b: string | null; published: string | null; source: string | null; publication_source: string | null;
    episode_id: string | null; window_version: number | null; complete: boolean; replayable: boolean;
    windows: { episodeId: string; windowVersion: number; startAt: string | null; endAt: string | null }[];
    daily: Daily[]; groups: LagGroup[]; median: number | null; sample: number; early: number; outside: number;
    day_one: number; day_three: number; last_day: number;
  }>(sql`${trendFacts([id], q, asOf)},
    events AS MATERIALIZED (
      SELECT l.id,l.registration_id,l.revision_no,l.created_at,l.event_order,l.action,l.to_status,l.from_status,
        r.status AS current_status,r.revision_no AS current_revision,
        lag(l.to_status) OVER sequence AS previous,lead(l.created_at) OVER sequence AS stop
      FROM registration_audit_log l JOIN records r ON r.id=l.registration_id
      WHERE l.created_at<=${asOf}::timestamptz
      WINDOW sequence AS (PARTITION BY l.registration_id ORDER BY l.created_at,l.event_order,l.id)
    ), history AS (
      SELECT complete AND NOT EXISTS (
        SELECT 1 FROM events e
        WHERE e.revision_no IS NULL OR e.event_order IS NULL OR (e.previous IS NOT NULL AND e.previous<>e.from_status)
          OR (e.stop IS NULL AND (e.to_status<>e.current_status OR e.revision_no<>e.current_revision))
      ) AND NOT EXISTS (
        SELECT 1 FROM facts f WHERE NOT EXISTS (SELECT 1 FROM events e
          WHERE e.registration_id=f.registration_id AND e.revision_no=f.revision_no
            AND e.action IN ('submit','resubmit') AND e.created_at=f.submitted_at)
      ) AS replayable FROM schedules
    ), firsts AS (
      SELECT p.first_submitted_at AS at,${group} AS label,extract(epoch FROM (p.first_submitted_at-s.published))/3600 AS hours
      FROM people p JOIN schedules s USING(competition_id)
      WHERE s.published IS NULL OR p.first_submitted_at>=s.published
    ), bounds AS (
      SELECT greatest(coalesce(published,(SELECT min(at) FROM firsts),a),${q.from ?? null}::timestamptz,
          ${q.firstFrom ?? null}::timestamptz) AS start,
        least(${asOf}::timestamptz,${q.to ?? null}::timestamptz-interval '1 microsecond',
          ${q.firstTo ?? null}::timestamptz-interval '1 microsecond',
          greatest(coalesce(b,${asOf}::timestamptz),published,(SELECT max(at) FROM firsts),(SELECT max(created_at) FROM events))) AS stop
      FROM schedules
    ), calendar AS (
      SELECT (start AT TIME ZONE 'Asia/Shanghai')::date AS first_day,(stop AT TIME ZONE 'Asia/Shanghai')::date AS last_day
      FROM bounds WHERE start<=stop
    ), days AS (
      SELECT first_day+t AS day FROM calendar CROSS JOIN LATERAL
        generate_series(0,least(last_day-first_day,${limits.maxTrendPoints})) t
    ), arrivals AS (
      SELECT (at AT TIME ZONE 'Asia/Shanghai')::date AS day,count(*) AS added FROM firsts GROUP BY 1
    ),
    -- Merge overlapping registrations per student before summing day-end changes.
    active AS (
      SELECT f.participant_key,unnest(range_agg(daterange((e.created_at AT TIME ZONE 'Asia/Shanghai')::date,
        (CASE WHEN e.stop<=b.stop THEN e.stop AT TIME ZONE 'Asia/Shanghai' END)::date,'[)'))) AS span
      FROM events e JOIN facts f USING(registration_id,revision_no) JOIN people p USING(competition_id,participant_key)
      CROSS JOIN bounds b
      WHERE e.created_at<=b.stop AND e.to_status IN ('submitted','approved') GROUP BY f.participant_key
    ), changes AS (
      SELECT day,sum(delta) AS delta FROM (
        SELECT greatest(lower(span),first_day) AS day,1 AS delta FROM active CROSS JOIN calendar
          WHERE upper_inf(span) OR upper(span)>first_day
        UNION ALL SELECT upper(span),-1 FROM active CROSS JOIN calendar WHERE upper(span)>first_day
      ) edges GROUP BY day
    ), totals AS (
      SELECT d.day,coalesce(added,0) AS added,sum(coalesce(added,0)) OVER (ORDER BY d.day) AS cumulative,
        CASE WHEN replayable THEN sum(coalesce(delta,0)) OVER (ORDER BY d.day) END AS effective
      FROM days d CROSS JOIN history LEFT JOIN arrivals USING(day) LEFT JOIN changes USING(day)
    ), grouped AS (
      SELECT label,count(*) AS n,percentile_cont(0.5) WITHIN GROUP (ORDER BY hours) AS median
      FROM firsts WHERE label IS NOT NULL AND hours IS NOT NULL GROUP BY label LIMIT ${limits.maxGroups+1}
    )
    SELECT s.*,replayable,
      coalesce((SELECT jsonb_agg(jsonb_build_object('episodeId',episode_id,'windowVersion',window_version,
        'startAt',start_at,'endAt',end_at) ORDER BY effective_from DESC,window_version DESC)
        FROM (SELECT * FROM competition_registration_window WHERE competition_id=s.competition_id
          ORDER BY effective_from DESC,window_version DESC LIMIT ${limits.maxGroups+1}) w),'[]') AS windows,
      coalesce((SELECT jsonb_agg(jsonb_build_object('date',day,'added',added,'cumulative',cumulative,
        'effective',effective) ORDER BY day) FROM totals),'[]') AS daily,
      coalesce((SELECT jsonb_agg(jsonb_build_object('label',label,'sampleSize',n,'medianHours',median)
        ORDER BY label) FROM grouped),'[]') AS groups,
      (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY hours) FROM firsts) AS median,
      (SELECT count(hours)::int FROM firsts) AS sample,
      (SELECT count(*)::int FROM firsts WHERE hours<=24) AS day_one,
      (SELECT count(*)::int FROM firsts WHERE hours<=72) AS day_three,
      (SELECT count(*)::int FROM firsts WHERE at>b-interval '24 hours' AND at<=b) AS last_day,
      (SELECT count(*)::int FROM people WHERE first_submitted_at<published) AS early,
      (SELECT count(DISTINCT f.participant_key)::int FROM facts f JOIN people p USING(competition_id,participant_key)
        WHERE f.submitted_at<a OR f.submitted_at>b) AS outside
    FROM schedules s CROSS JOIN history`);
  if (q.episodeId && !row.episode_id) throw new ParticipationError(404, "WINDOW_NOT_FOUND", "报名窗口不存在。");
  if (row.daily.length > limits.maxTrendPoints || row.groups.length > limits.maxGroups || row.windows.length > limits.maxGroups) {
    throw new ParticipationError(413, "TREND_LIMIT", "时间桶或分组过多，请缩小范围。");
  }
  const lifecycle = (await getParticipationLifecycle(tx, [id], q, asOf)).get(id) ?? [];
  const iso = (time: string | null) => time ? new Date(time).toISOString() : null;
  const a = row.a ? Date.parse(row.a) : NaN;
  const b = row.b ? Date.parse(row.b) : NaN;
  const p = row.published ? Date.parse(row.published) : NaN;
  const hour = 3_600_000;
  const from = Math.max(...[q.from, q.firstFrom].map(t => t ? Date.parse(t) : -Infinity));
  const to = Math.min(...[q.to, q.firstTo].map(t => t ? Date.parse(t) : Infinity));
  const metric = (value: number, start: number, end: number, deadline = false) => {
    if (!row.published || !Number.isFinite(start) || !Number.isFinite(end) || (deadline && !(a < b))) {
      return { value: null, status: "unavailable" as const };
    }
    if ((deadline && start < a) || !row.complete || start < from || end >= to || end > Date.parse(asOf) || end > b || start < p) {
      return { value: null, status: "incomplete" as const };
    }
    return { value, status: "complete" as const };
  };
  const daily = row.daily.map(point => {
    const day = Date.parse(point.date + "T00:00:00+08:00");
    return { ...point, drilldownFilter: {
      countingBasis: "ever-submitted" as const, firstFrom: new Date(Math.max(day, from, Number.isFinite(p) ? p : day)).toISOString(),
      firstTo: new Date(Math.min(day + 24 * hour, to)).toISOString(),
    } };
  });
  return {
    entryPublishedAt: iso(row.published), registrationStartAt: iso(row.a), registrationEndAt: iso(row.b),
    episodeId: row.episode_id, windowVersion: row.window_version, recalculated: (row.window_version ?? 0) > 1,
    publicationSource: row.publication_source, windowSource: row.source,
    publicationTiming: !Number.isFinite(p - a) ? "unknown" : p < a ? "early" : p > a ? "late" : "on-time",
    historyComplete: row.replayable && Boolean(row.published) && row.source === "live" && b > a,
    daily, lifecycle,
    availableWindows: row.windows.map(w => ({ ...w, startAt: iso(w.startAt), endAt: iso(w.endAt) })),
    after24h: metric(row.day_one, p, p + 24 * hour), after72h: metric(row.day_three, p, p + 72 * hour),
    last24h: metric(row.last_day, b - 24 * hour, b, true),
    anomalies: { beforePublication: row.published ? row.early : null, outsideWindow: b > a ? row.outside : null, reversedWindow: b <= a },
    lag: {
      status: !row.published ? "unavailable" : row.complete ? "complete" : "partial",
      sampleSize: row.sample, medianHours: row.median,
      buckets: row.published ? [
        { label: "[0,24] h", count: row.day_one },
        { label: "(24,72] h", count: row.day_three - row.day_one },
        { label: ">72 h", count: row.sample - row.day_three },
      ] : [],
      groups: row.groups,
    },
  };
}
