import { notFound } from "next/navigation";

import { auth } from "@/lib/auth/auth";
import { ClubContentTabs } from "@/components/clubs/club-content-tabs";
import { ClubDetailHero } from "@/components/clubs/club-detail-hero";
import { NewFooter } from "@/components/marketing/new-footer";
import { NewNavbar } from "@/components/marketing/new-navbar";
import { reportEvent } from "@/lib/server/observability";
import {
  getClubBySlug,
  getClubContacts,
  listPublishedClubContents,
} from "@/server/repositories/club-repository";

const CONTENT_LIST_LIMIT = 30;

export default async function ClubDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;

  const [club, session] = await Promise.all([getClubBySlug(slug), auth()]);

  if (!club || !club.isActive) {
    notFound();
  }

  const [contacts, recruitment, activity, announcement, eventSummary] =
    await Promise.all([
      getClubContacts(club.id),
      listPublishedClubContents(club.id, "recruitment", CONTENT_LIST_LIMIT),
      listPublishedClubContents(club.id, "activity", CONTENT_LIST_LIMIT),
      listPublishedClubContents(club.id, "announcement", CONTENT_LIST_LIMIT),
      listPublishedClubContents(club.id, "event_summary", CONTENT_LIST_LIMIT),
    ]);

  const currentUser = session?.user
    ? { name: session.user.name ?? "未命名用户", role: session.user.role }
    : null;

  await reportEvent({
    userId: session?.user?.id,
    eventType: "view_club_detail",
    targetType: "club",
    targetId: club.id,
    sourcePage: `/clubs/${club.slug}`,
    metadata: {
      recruitmentCount: recruitment.length,
      activityCount: activity.length,
    },
  });

  return (
    <div className="relative min-h-screen bg-background">
      <NewNavbar currentUser={currentUser} />
      <main>
        <ClubDetailHero club={club} contacts={contacts} />
        <section className="py-6 sm:py-10">
          <div className="mx-auto max-w-[1400px] px-4 md:px-6">
            <ClubContentTabs
              clubSlug={club.slug}
              recruitment={recruitment}
              activity={activity}
              announcement={announcement}
              eventSummary={eventSummary}
            />
          </div>
        </section>
      </main>
      <NewFooter />
    </div>
  );
}
