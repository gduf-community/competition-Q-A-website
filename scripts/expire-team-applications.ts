import { randomUUID } from "node:crypto";
import { z } from "zod";
import { and, count, eq, inArray } from "drizzle-orm";
import { resolveCurrentSessionUser } from "../src/lib/auth/operator-session";
import { getDb } from "../src/lib/db/client";
import { teamJoinApplications } from "../src/lib/db/schema";
import { assertTeamEnrollmentEnabled } from "../src/lib/team-policy";
import { assertCanReviewTeam } from "../src/server/permissions/team-permissions";
import { expireTeamApplicationsForCompetition } from "../src/server/repositories/team-repository";

async function main() {
  const args = process.argv.slice(2);
  const value = (flag: string) => args[args.indexOf(flag) + 1];
  const competitionId = z.uuid().parse(args.includes("--competition-id") ? value("--competition-id") : undefined);
  const actorId = z.uuid().parse(args.includes("--actor-id") ? value("--actor-id") : undefined);
  const actor = await resolveCurrentSessionUser(actorId);
  if (!actor) throw new Error("收尾操作者必须是当前有效的数据库账号。");
  assertCanReviewTeam(actor, competitionId);
  assertTeamEnrollmentEnabled(competitionId);
  if (!args.includes("--apply")) {
    const [row] = await getDb().select({ pending: count() }).from(teamJoinApplications).where(and(
      eq(teamJoinApplications.competitionId, competitionId),
      inArray(teamJoinApplications.status, ["pending_leader_review", "pending_admin_review"]),
    ));
    console.log(JSON.stringify({ dryRun: true, pending: row.pending, message: "添加 --apply 才会执行截止收尾；每次最多100条，所有转换重新核验截止与当前授权。" }));
  } else {
    const result = await expireTeamApplicationsForCompetition(competitionId, { actor, idempotencyKey: randomUUID(), requestId: randomUUID() });
    console.log(JSON.stringify({ expired: result.expired.length, hasMore: result.hasMore }));
  }
}
void main().catch(() => {
  console.error("截止收尾失败；请核查参数、比赛窗口、开关与操作者有效授权。");
  process.exitCode = 1;
}).finally(async () => {
  const globals = globalThis as typeof globalThis & { __competitionPool?: { end(): Promise<void> } };
  await globals.__competitionPool?.end();
});
