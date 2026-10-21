import { officialAwardReportRequest } from "@/app/api/official-awards-report";
export async function GET(request: Request, { params }: { params: Promise<{ personId: string }> }) {
  return officialAwardReportRequest(request, "person", false, (await params).personId);
}
