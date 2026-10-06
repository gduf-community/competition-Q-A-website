import { withApiGuard } from "@/lib/security/api-guard";
import { getVisibleAwardById } from "@/server/repositories/award-showcase-repository";
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withApiGuard(request, { scope: "api:awards:detail" }, async () => {
    const { id } = await params; const award = await getVisibleAwardById(id);
    return award ? Response.json({ award }) : Response.json({ message: "成果不存在。" }, { status: 404 });
  });
}
