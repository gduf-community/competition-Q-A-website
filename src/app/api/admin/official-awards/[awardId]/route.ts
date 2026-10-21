import { awardUuid } from "@/lib/contracts/official-awards";
import { officialAwardRequest, readOfficialAwardJson } from "@/app/api/official-awards-command";
import { changeOfficialAward, getOfficialAwardCompetition } from "@/server/repositories/official-awards-repository";

export async function PATCH(request: Request, { params }: { params: Promise<{ awardId: string }> }) {
  let awardId: string;
  return officialAwardRequest(request, "correct", async () => {
    awardId = awardUuid.parse((await params).awardId);
    return getOfficialAwardCompetition(awardId);
  }, async actor => changeOfficialAward(actor, awardId!, "patch", await readOfficialAwardJson(request)));
}
