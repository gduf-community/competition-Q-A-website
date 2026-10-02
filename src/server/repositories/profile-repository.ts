import { eq } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { users, userProfiles } from "@/lib/db/schema";
import { normalizeUploadPublicUrl } from "@/lib/storage/public-url";
import {
  getPublishedPostsForUser,
  getPublishedPostById,
  type ExperiencePostRow,
} from "@/server/repositories/experience-post-repository";
import {
  listActive,
  getForUser,
  type HallOfFameRow,
} from "@/server/repositories/hall-of-fame-repository";
import {
  users as mockUsers,
  hallOfFameEntries as mockHallOfFame,
  experiencePosts as mockExperience,
  type HallOfFameEntry,
  type ExperiencePost,
} from "@/lib/mock-data";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PublicExperiencePost {
  id: string;
  userId: string;
  userName: string;
  competitionTitle: string;
  title: string;
  content: string;
  awardLevel: string;
  coverImage: string | null;
  publishedAt: string;
}

export interface PublicHallOfFameEntry {
  id: string;
  userId: string;
  userName: string;
  userImage: string | null;
  college: string | null;
  tag: string;
  bio: string;
  displayOrder: number;
}

export interface PublicProfile {
  id: string;
  name: string;
  college: string | null;
  image: string | null;
  hallOfFame: PublicHallOfFameEntry;
  experiencePosts: PublicExperiencePost[];
}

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
    const dbEntries = await listActive();
    return dbEntries.map(dbHofToPublic);
  }
  return [...mockHallOfFame]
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
      hallOfFame: hofEntry,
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
