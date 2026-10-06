import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { withApiGuard } from "@/lib/security/api-guard";
import { getCompetitionById } from "@/server/repositories/competition-repository";
import { listPublishedPostsByCompetition } from "@/server/repositories/experience-post-repository";
import { getHallOfFameEntries } from "@/server/repositories/profile-repository";
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withApiGuard(request, { scope: "api:competitions:showcase" }, async () => {
    const { id } = await params;
    const competition = await getCompetitionById(id);
    if (!competition || ["draft", "archived"].includes(competition.status)) return Response.json({ message: "比赛不存在。" }, { status: 404 });
    const [posts, people] = await Promise.all([listPublishedPostsByCompetition(id, 20), getHallOfFameEntries()]);
    const authors = new Set(posts.map(post => post.userId));
    return Response.json(await resolvePublicAssetUrls({ posts, entries: people.filter(person => authors.has(person.userId)).slice(0,5) }));
  });
}
