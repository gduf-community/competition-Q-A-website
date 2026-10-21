import { awardUuid } from "@/lib/contracts/official-awards";
import { officialAwardRequest, readOfficialAwardJson } from "@/app/api/official-awards-command";
import { getAwardImportCompetition } from "@/server/repositories/official-awards-import-repository";
import { commitOfficialAwards } from "@/server/repositories/official-awards-repository";

export async function POST(request: Request, { params }: { params: Promise<{ batchId: string }> }) {
  let batchId: string;
  return officialAwardRequest(request, "commit", async () => {
    batchId = awardUuid.parse((await params).batchId);
    return getAwardImportCompetition(batchId);
  }, async actor => commitOfficialAwards(actor, batchId!, awardUuid.parse(request.headers.get("idempotency-key")), await readOfficialAwardJson(request)));
}
