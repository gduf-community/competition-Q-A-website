import { z } from "zod";
import { HALL_OF_FAME_ERROR_STATUS } from "@/lib/contracts/hall-of-fame";
import { HallEnrollmentError } from "@/server/services/hall-of-fame-enrollment-service";
import { HallPortraitError } from "@/server/services/hall-of-fame-portrait-service";

export function hallPhotoErrorResponse(error: unknown): Response {
  if (error instanceof HallEnrollmentError) {
    return Response.json({ code: error.code, message: error.message }, { status: HALL_OF_FAME_ERROR_STATUS[error.code] });
  }
  if (error instanceof HallPortraitError) return Response.json({ message: error.message }, { status: error.status });
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return Response.json({ code: "INVALID_INPUT", message: "请核对换照参数。" }, { status: 400 });
  }
  return Response.json({ code: "UNAVAILABLE", message: "换照服务暂不可用。" }, { status: 503 });
}
