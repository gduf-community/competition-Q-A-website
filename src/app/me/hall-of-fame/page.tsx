import { HallOfFameStatusCard } from "@/components/profile/hall-of-fame-status-card";
import { PageHeader } from "@/components/shared/page-header";
import { getSessionUser } from "@/lib/auth/session";
import { isDatabaseConfigured } from "@/lib/db/config";
import { hallOfFameEntries as mockHallOfFame } from "@/lib/mock-data";
import { getForUser } from "@/server/repositories/hall-of-fame-repository";
import { getMeProfile } from "@/server/repositories/me-profile-repository";

export default async function MyHallOfFamePage() {
  const sessionUser = await getSessionUser();
  const userId = sessionUser.id!;

  const profile = await getMeProfile(userId);

  let entry: { tag: string; bio: string; status?: string } | null = null;

  if (isDatabaseConfigured()) {
    try {
      const dbEntry = await getForUser(userId);
      if (dbEntry) {
        entry = {
          tag: dbEntry.tag,
          bio: dbEntry.status === "active" ? dbEntry.adminBio ?? dbEntry.bio : dbEntry.bio,
          status: dbEntry.status,
        };
      }
    } catch {
      // fall through to mock
    }
  }

  if (!entry) {
    const mockEntry = mockHallOfFame.find((item) => item.userId === userId);
    if (mockEntry) {
      entry = {
        tag: mockEntry.tag,
        bio: mockEntry.bio,
        status: "active",
      };
    }
  }

  const displaySettings = {
    publicShowAvatar: profile?.profile?.publicShowAvatar ?? true,
    publicShowCollegeMajor: profile?.profile?.publicShowCollegeMajor ?? true,
    publicShowTitles: profile?.profile?.publicShowTitles ?? true,
  };

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="个人中心"
        title="名人堂展示"
        description="名人堂资料需由超级管理员邀请后填写，并由超级管理员审核。"
      />
      <HallOfFameStatusCard
        entry={entry}
        userId={userId}
        userName={sessionUser.name}
        displaySettings={displaySettings}
      />
    </div>
  );
}
