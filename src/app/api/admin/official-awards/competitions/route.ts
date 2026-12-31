import { z } from "zod";
import { officialAwardRequest } from "@/app/api/official-awards-command";
import { awardUuid, OfficialAwardError } from "@/lib/contracts/official-awards";
import { listAwardProgress } from "@/server/repositories/official-awards-import-repository";

const progressQuery = z.strictObject({
  ids: z.string().transform(value => value.split(",")).pipe(z.array(awardUuid).min(1).max(50)),
  draftsFor: awardUuid.optional(), page: z.coerce.number().int().min(1).max(100000).default(1),
});

export function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  let query: z.infer<typeof progressQuery>;
  return officialAwardRequest(request, "progress", async () => {
    if (new Set(params.keys()).size !== params.size) throw new OfficialAwardError("INVALID_INPUT", 400, "不允许重复查询参数。");
    query = progressQuery.parse(Object.fromEntries(params));
    return query.ids[0];
  }, actor => listAwardProgress(actor, query.ids, query.draftsFor, query.page));
}
