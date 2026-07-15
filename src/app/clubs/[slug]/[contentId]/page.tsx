import { notFound } from "next/navigation";

import { auth } from "@/lib/auth/auth";
import { clubsData } from "@/lib/data/clubs";
import { ClubContentDetail } from "@/components/clubs/club-content-detail";
import { NewFooter } from "@/components/marketing/new-footer";
import { NewNavbar } from "@/components/marketing/new-navbar";
import { reportEvent } from "@/lib/server/observability";
import { getPublishedClubContentById } from "@/server/repositories/club-repository";

export default async function ClubContentDetailPage({
  params,
}: {
  params: Promise<{ slug: string; contentId: string }>;
}) {
  const { slug, contentId } = await params;

  const [club, session] = await Promise.all([
    Promise.resolve(clubsData.find((c) => c.id === slug) ?? null),
    auth(),
  ]);

  if (!club) {
    notFound();
  }

  const content = await getPublishedClubContentById(contentId);
  if (!content || content.clubSlug !== slug) {
    notFound();
  }

  const currentUser = session?.user
    ? { name: session.user.name ?? "未命名用户", role: session.user.role }
    : null;

  await reportEvent({
    userId: session?.user?.id,
    eventType: "view_club_content_detail",
    targetType: "club_content",
    targetId: content.id,
    sourcePage: `/clubs/${slug}/${content.id}`,
    metadata: {
      clubSlug: slug,
      contentType: content.contentType,
    },
  });

  return (
    <div className="relative min-h-screen bg-background">
      <NewNavbar currentUser={currentUser} />
      <main>
        <ClubContentDetail
          clubSlug={slug}
          clubName={club.name}
          content={content}
        />
      </main>
      <NewFooter />
    </div>
  );
}
