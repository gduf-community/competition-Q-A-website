import { awardUuid, OfficialAwardError } from "@/lib/contracts/official-awards";
import { officialAwardRequest } from "@/app/api/official-awards-command";
import { exportOfficialAwards } from "@/server/services/official-awards-export-service";

export async function GET(request: Request, { params }: { params: Promise<{ competitionId: string }> }) {
  let competitionId: string;
  return officialAwardRequest(request, "export", async () => competitionId = awardUuid.parse((await params).competitionId), async actor => {
    const query = new URL(request.url).searchParams;
    if (new Set(query.keys()).size !== [...query.keys()].length) throw new OfficialAwardError("INVALID_QUERY", 400, "不允许重复查询参数。");
    const file = await exportOfficialAwards(actor, competitionId!, Object.fromEntries(query));
    return new Response(new Uint8Array(file.body), { headers: file.headers });
  });
}
