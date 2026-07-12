import { notFound } from "next/navigation";

import { auth } from "@/lib/auth/auth";
import { ClubContentDetail } from "@/components/clubs/club-content-detail";
import { NewFooter } from "@/components/marketing/new-footer";
import { NewNavbar } from "@/components/marketing/new-navbar";
import { reportEvent } from "@/lib/server/observability";
import {
  getClubBySlug,
  getPublishedClubContentById,
} from "@/server/repositories/club-repository";

export default async function ClubContentDetailPage({
  params,
}: {
  params: Promise<{ slug: string; contentId: string }>;
}) {
  const { slug, contentId } = await params;

  const [club, session] = await Promise.all([getClubBySlug(slug), auth()]);
  if (!club || !club.isActive) {
    notFound();
  }

  const content = await getPublishedClubContentById(contentId);
  if (!content || content.clubId !== club.id) {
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
    sourcePage: `/clubs/${club.slug}/${content.id}`,
    metadata: {
      clubId: club.id,
      contentType: content.contentType,
    },
  });

  return (
    <div className="relative min-h-screen bg-background">
      <NewNavbar currentUser={currentUser} />
      <main>
        <ClubContentDetail
          clubSlug={club.slug}
          clubName={club.name}
          content={content}
        />
      </main>
      <NewFooter />
    </div>
  );
}
