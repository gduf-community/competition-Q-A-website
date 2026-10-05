import type { PublicExperiencePost, PublicHallOfFameEntry, PublicProfile } from "@/lib/contracts/profiles";
export type { PublicExperiencePost, PublicHallOfFameEntry, PublicProfile } from "@/lib/contracts/profiles";
import { eq } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { users, userProfiles, hallOfFameEntries } from "@/lib/db/schema";
import { normalizeUploadPublicUrl } from "@/lib/storage/public-url";
import type { ExperiencePostRow } from "@/lib/contracts/profiles";
import { getPublishedPostsForUser, getPublishedPostById } from "@/server/repositories/experience-post-repository";
import type { HallOfFameRow } from "@/lib/contracts/profiles";
import { getForUser } from "@/server/repositories/hall-of-fame-repository";
import type { HallOfFameEntry, ExperiencePost } from "@/lib/types";
import { users as mockUsers, hallOfFameEntries as mockHallOfFame, experiencePosts as mockExperience } from "@/lib/mock-data";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mockHofToPublic(e: HallOfFameEntry): PublicHallOfFameEntry {
  return {
    id: e.id,
    userId: e.userId,
    userName: e.userName,
    userImage: normalizeUploadPublicUrl(e.userImage),
    college: e.college,
    tag: e.tag,
    bio: e.bio,
    displayOrder: e.displayOrder,
  };
}

function dbHofToPublic(r: HallOfFameRow): PublicHallOfFameEntry {
  return {
    id: r.id,
    userId: r.userId,
    userName: r.userName,
    userImage: normalizeUploadPublicUrl(r.userImage),
    college: r.college,
    tag: r.tag,
    bio: r.adminBio ?? r.bio,
    displayOrder: r.displayOrder,
  };
}

function mockToPublicPost(p: ExperiencePost): PublicExperiencePost {
  return {
    id: p.id,
    userId: p.userId,
    userName: p.userName,
    competitionTitle: p.competitionTitle,
    title: p.title,
    content: p.content,
    awardLevel: p.awardLevel,
    coverImage: p.coverImage,
    publishedAt: p.publishedAt,
  };
}

function dbToPublicPost(
  r: ExperiencePostRow,
  userName: string,
): PublicExperiencePost {
  return {
    id: r.id,
    userId: r.userId,
    userName,
    competitionTitle: r.competitionTitle ?? "",
    title: r.title,
    content: r.content,
    awardLevel: r.awardLevel ?? "",
    coverImage: r.coverImage,
    publishedAt: r.publishedAt
      ? r.publishedAt.toISOString().slice(0, 10)
      : r.createdAt.toISOString().slice(0, 10),
  };
}

export async function getHallOfFameEntries(): Promise<PublicHallOfFameEntry[]> {
  if (!isDemoDataEnabled()) {
    const rows = await getDb().select({
      id: hallOfFameEntries.id, userId: users.id, userName: users.name,
      userImage: users.image, college: users.college, tag: hallOfFameEntries.tag,
      bio: hallOfFameEntries.bio, adminBio: hallOfFameEntries.adminBio,
      displayOrder: hallOfFameEntries.displayOrder,
      showAvatar: userProfiles.publicShowAvatar, showCollege: userProfiles.publicShowCollegeMajor,
      showTitles: userProfiles.publicShowTitles,
    }).from(hallOfFameEntries).innerJoin(users, eq(users.id, hallOfFameEntries.userId))
      .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
      .where(eq(hallOfFameEntries.status, "active"))
      .orderBy(hallOfFameEntries.displayOrder, hallOfFameEntries.id);
    return rows.map(row => ({ id: row.id, userId: row.userId, userName: row.userName,
      userImage: row.showAvatar === false ? null : normalizeUploadPublicUrl(row.userImage),
      college: row.showCollege === false ? null : row.college,
      tag: row.showTitles === false ? "" : row.tag,
      bio: row.adminBio ?? row.bio, displayOrder: row.displayOrder }));
  }
  return [...mockHallOfFame]
    .filter(row => row.status === "active")
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map(mockHofToPublic);
}

export async function getPublicProfile(
  userId: string,
): Promise<PublicProfile | null> {
  const isUuid = UUID_RE.test(userId);

  if (!isDemoDataEnabled()) {
    if (!isUuid) return null;
    const dbEntry = await getForUser(userId);
    const hofEntry =
      dbEntry && dbEntry.status === "active" ? dbHofToPublic(dbEntry) : null;
    if (!hofEntry) return null;

    const db = getDb();
    const userRow = await db.query.users.findFirst({
      where: eq(users.id, userId),
    });
    if (!userRow) return null;

    const profileRow = await db.query.userProfiles.findFirst({
      where: eq(userProfiles.userId, userId),
    });

    const showCollege = profileRow?.publicShowCollegeMajor ?? true;
    const showAvatar = profileRow?.publicShowAvatar ?? true;

    const dbPosts = await getPublishedPostsForUser(userId);
    const posts = dbPosts.map((p) => dbToPublicPost(p, userRow.name));

    return {
      id: userRow.id,
      name: userRow.name,
      college: showCollege ? userRow.college : null,
      image: showAvatar ? normalizeUploadPublicUrl(userRow.image) : null,
      hallOfFame: { ...hofEntry, userImage: showAvatar ? hofEntry.userImage : null,
        college: showCollege ? hofEntry.college : null,
        tag: profileRow?.publicShowTitles === false ? "" : hofEntry.tag },
      experiencePosts: posts,
    };
  }

  const mockEntry = mockHallOfFame.find((e) => e.userId === userId);
  if (!mockEntry) return null;
  const hofEntry = mockHofToPublic(mockEntry);

  const user = mockUsers.find((u) => u.id === userId);
  if (!user) return null;

  const mockPosts = mockExperience.filter(
    (p) => p.userId === userId && p.isPublished,
  );

  return {
    id: user.id,
    name: user.name,
    college: user.college,
    image: null,
    hallOfFame: hofEntry,
    experiencePosts: mockPosts.map(mockToPublicPost),
  };
}

export async function getPublishedExperiencePost(
  userId: string,
  postId: string,
): Promise<PublicExperiencePost | null> {
  const isUuid = UUID_RE.test(userId) && UUID_RE.test(postId);
  if (!isDemoDataEnabled()) {
    if (!isUuid) return null;
    const dbPost = await getPublishedPostById(postId);
    if (dbPost && dbPost.userId === userId) {
      const db = getDb();
      const userRow = await db.query.users.findFirst({
        where: eq(users.id, userId),
      });
      return dbToPublicPost(dbPost, userRow?.name ?? "");
    }
    return null;
  }

  const post = mockExperience.find(
    (p) => p.id === postId && p.userId === userId && p.isPublished,
  );
  return post ? mockToPublicPost(post) : null;
}
