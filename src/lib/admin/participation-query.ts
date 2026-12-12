import { z } from "zod";
import { competitionStatusValues } from "@/lib/competition-status";
import { participationLimits as limits, participationStatuses } from "./participation-metrics";

export type ParticipationView = "list" | "overview" | "trend" | "distribution" | "participants" | "compare" | "relations" | "intersection" | "export";
export class ParticipationError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409 | 413 | 503, readonly code: string, message: string) {
    super(message);
  }
}
const instant = z.iso.datetime({ offset: true });
const label = z.string().trim().min(1).max(120);
const positive = z.union([z.string().regex(/^[1-9]\d{0,6}$/), z.number()]).transform(Number).pipe(z.number().int().positive());
const status = z.enum(participationStatuses);
const schema = z.strictObject({
  countingBasis: z.enum(["current-effective", "ever-submitted", "approved", "record"]).default("current-effective"),
  registrationStatus: z.union([z.string().transform(s => s.split(",")), z.array(status)]).pipe(z.array(status).min(1).max(6)).optional(),
  from: instant.optional(), to: instant.optional(), firstFrom: instant.optional(), firstTo: instant.optional(),
  populationGroup: z.union([z.boolean(), z.enum(["true", "false"]).transform(v => v === "true")]).optional(),
  grade: label.optional(), major: label.optional(), college: label.optional(),
  snapshotToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  episodeId: z.uuid().optional(), windowVersion: positive.optional(), groupBy: z.enum(["grade", "major"]).optional(),
  q: label.optional(), category: label.optional(), competitionStatus: z.enum(competitionStatusValues).optional(),
  year: positive.pipe(z.number().min(1900).max(2200)).optional(),
  page: positive.pipe(z.number().max(10000)).default(1),
  pageSize: positive.pipe(z.number().max(limits.maxPageSize)).default(limits.defaultPageSize),
  sort: z.enum(["deadline", "participants", "title", "start"]).default("deadline"),
});
export type ParticipationQuery = z.infer<typeof schema>;

export function parseParticipationQuery(params: URLSearchParams, view: ParticipationView, body?: Record<string, unknown>) {
  const invalid = () => new ParticipationError(400, "INVALID_QUERY", "筛选条件或查询范围无效。");
  const input: Record<string, unknown> = { ...body };
  for (const [key, value] of params) {
    if (key === "ids" && (view === "compare" || view === "relations")) continue;
    if (Object.prototype.hasOwnProperty.call(input, key) || key === "__proto__") throw invalid();
    input[key] = value;
  }
  const list = view === "list";
  if (!list && ["q", "category", "year", "competitionStatus", "sort"].some(key => key in input)) throw invalid();
  if (!list && !["participants", "intersection"].includes(view) && ("page" in input || "pageSize" in input)) throw invalid();
  if (view !== "trend" && "groupBy" in input) throw invalid();
  if (view === "trend") {
    if (input.registrationStatus || (input.countingBasis && input.countingBasis !== "ever-submitted")) throw invalid();
    input.countingBasis = "ever-submitted";
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw invalid();
  const query = parsed.data;
  if (query.registrationStatus) {
    if (query.countingBasis === "ever-submitted" || query.countingBasis === "approved") throw invalid();
    query.countingBasis = "record";
  }
  for (const [a, b] of [[query.from, query.to], [query.firstFrom, query.firstTo]]) {
    if (a && b && (Date.parse(a) >= Date.parse(b) || Date.parse(b) - Date.parse(a) > limits.maxDays * 86400000)) throw invalid();
  }
  if (query.windowVersion && !query.episodeId) throw invalid();
  return query;
}

export function requestedCompetitions(request: Request) {
  const params = new URL(request.url).searchParams;
  return params.getAll("ids").length === 1 ? params.get("ids")!.split(",") : [];
}

export function validateCompetitionSelection(ids: string[] | null, view: ParticipationView, scope: string[] | null) {
  if (ids === null && view === "list") return scope;
  const multi = ["compare", "relations", "intersection"].includes(view);
  const max = view === "compare" ? limits.maxCompare : view === "relations" ? limits.maxRelations : view === "intersection" ? 2 : 1;
  if (!ids || ids.length < (multi ? 2 : 1) || ids.length > max || ids.some(id => !z.uuid().safeParse(id).success)
    || new Set(ids.map(id => id.toLowerCase())).size !== ids.length) {
    throw new ParticipationError(400, "INVALID_SELECTION", "比赛编号或比赛数量无效。");
  }
  const normalized = ids.map(id => id.toLowerCase());
  if (scope && normalized.some(id => !scope.includes(id))) throw new ParticipationError(403, "FORBIDDEN", "无权查看所选比赛。");
  return normalized;
}
