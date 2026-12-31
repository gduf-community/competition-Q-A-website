import { awardImportRequest } from "@/app/api/official-awards-import";

export const runtime = "nodejs";
export function POST(request: Request) {
  return awardImportRequest(request, false);
}
