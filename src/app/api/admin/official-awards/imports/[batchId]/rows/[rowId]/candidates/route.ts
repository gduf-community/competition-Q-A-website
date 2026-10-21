import { awardUuid, OfficialAwardError } from "@/lib/contracts/official-awards";
import { officialAwardRequest } from "@/app/api/official-awards-command";
import { getAwardImportCompetition } from "@/server/repositories/official-awards-import-repository";
import { getOfficialAwardCandidates } from "@/server/repositories/official-awards-repository";

export async function GET(request: Request, { params }: { params: Promise<{ batchId: string; rowId: string }> }) {
  let batchId: string, rowId: string;
  return officialAwardRequest(request, "candidates", async () => {
    const ids = await params; batchId = awardUuid.parse(ids.batchId); rowId = awardUuid.parse(ids.rowId);
    return getAwardImportCompetition(batchId);
  }, async actor => {
    const query = new URL(request.url).searchParams;
    if (new Set(query.keys()).size !== [...query.keys()].length) throw new OfficialAwardError("INVALID_INPUT", 400, "不允许重复查询参数。");
    return getOfficialAwardCandidates(actor, batchId!, rowId!, Object.fromEntries(query));
  });
}
