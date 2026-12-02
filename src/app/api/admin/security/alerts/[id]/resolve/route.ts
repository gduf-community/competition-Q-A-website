import { changeAlertStatus, type AlertRouteContext } from "../change-alert-status";

export async function POST(request: Request, context: AlertRouteContext) {
  return changeAlertStatus(request, context, "resolve");
}
