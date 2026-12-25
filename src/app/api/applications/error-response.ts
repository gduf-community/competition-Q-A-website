import { NextResponse } from "next/server";
import { z } from "zod";
import { VerifiedTeamRegistrationError } from "@/lib/contracts/applications";
import { RegistrationInputError } from "@/lib/registration-policy";
import { TeamError } from "@/lib/team-policy";

// Only expose known business errors. Driver errors and private snapshots stay server-side.
const safeMessages = new Set([
  "比赛不存在。", "报名记录不存在。", "无权修改该报名记录。", "当前状态不允许修改报名信息。",
  "当前比赛不在报名阶段。", "报名尚未开始。", "报名已截止。",
  "所选子赛道不存在。", "请选择子赛道。", "不得修改报名所属比赛。", "不得修改原报名模式。",
  "原报名模式与比赛当前配置不一致，请联系管理员处理。",
  "登录会话已失效，请重新登录后重试。", "报名邮箱必须与当前登录账号一致。", "报名学号必须与当前登录账号一致。",
  "该比赛已存在一条活跃报名记录。", "该比赛的该子赛道已存在一条活跃报名记录。",
  "该比赛未选择子赛道的报名已存在一条活跃记录。",
]);

export function applicationErrorResponse(error: unknown, fallback: string) {
  if (error instanceof VerifiedTeamRegistrationError || error instanceof TeamError) {
    return NextResponse.json({ message: error.message, code: error.code }, { status: error.status });
  }
  if (error instanceof z.ZodError) return NextResponse.json({ message: "报名参数不合法，请检查后重试。" }, { status: 400 });
  if (error instanceof SyntaxError) return NextResponse.json({ message: "请求体格式不正确。" }, { status: 400 });
  if (error instanceof RegistrationInputError || (error instanceof Error &&
      (safeMessages.has(error.message) || error.message.startsWith("非法状态流转")))) {
    return NextResponse.json({ message: error.message }, { status: 400 });
  }
  if (error instanceof Error && error.message.includes("写操作已禁用")) {
    return NextResponse.json({ message: "报名服务暂不可用，请稍后再试。" }, { status: 503 });
  }
  return NextResponse.json({ message: fallback }, { status: 500 });
}
