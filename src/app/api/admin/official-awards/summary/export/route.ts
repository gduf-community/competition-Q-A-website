import { officialAwardReportRequest } from "@/app/api/official-awards-report";
export const GET = (request: Request) => officialAwardReportRequest(request, "summary", true);
