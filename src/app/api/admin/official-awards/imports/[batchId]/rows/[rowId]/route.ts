import { awardUuid } from "@/lib/contracts/official-awards";
import { officialAwardRequest, readOfficialAwardJson } from "@/app/api/official-awards-command";
import { getAwardImportCompetition } from "@/server/repositories/official-awards-import-repository";
import { patchOfficialAwardRow } from "@/server/repositories/official-awards-repository";

export async function PATCH(request: Request, { params }: { params: Promise<{ batchId: string; rowId: string }> }) {
  let batchId: string, rowId: string;
  return officialAwardRequest(request, "resolve", async () => {
    const ids = await params; batchId = awardUuid.parse(ids.batchId); rowId = awardUuid.parse(ids.rowId);
    return getAwardImportCompetition(batchId);
  }, async actor => patchOfficialAwardRow(actor, batchId!, rowId!, await readOfficialAwardJson(request)));
}
