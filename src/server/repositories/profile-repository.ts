import { searchInMemory, type SearchQuery } from "@/lib/search";
import { searchDeadline, SearchServiceError } from "@/lib/server/search-sql";
import type { PublicExperiencePost, PublicHallOfFameEntry } from "@/lib/contracts/profiles";
export type { PublicExperiencePost, PublicHallOfFameEntry, PublicProfile } from "@/lib/contracts/profiles";
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";

import { getHallOfFameLevelMeta, HALL_OF_FAME_LEVEL_ORDER, type HallOfFameLevel } from "@/lib/constants/hall-of-fame";
import type { PublicHallOfFameLevelDetail, PublicHallOfFameNamesOverview, PublicProfile as HallProfile } from "@/lib/contracts/hall-of-fame";
import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { users, userProfiles, hallOfFameEntries, hallOfFameMilestones, siteTeamMembers } from "@/lib/db/schema";
import { normalizeUploadPublicUrl } from "@/lib/storage/public-url";
import type { ExperiencePostRow } from "@/lib/contracts/profiles";
import { getPublishedPostsForUser, getPublishedPostById } from "@/server/repositories/experience-post-repository";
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
    bio: e.adminBio == null ? e.bio : "",
    displayOrder: e.displayOrder,
  };
}

const publicHallMember = and(eq(hallOfFameEntries.status, "active"), eq(users.status, "active"));
// A legacy override may have hidden the original. Neither text is cleared for publication.
const publicHallBio = sql<string>`CASE WHEN ${hallOfFameEntries.adminBio} IS NULL THEN ${hallOfFameEntries.bio} ELSE '' END`;
const publicHallName = sql<string>`case when ${hallOfFameEntries.publicConsentAt} is not null
  then coalesce(btrim(${hallOfFameEntries.displayName}), '')
  else coalesce(nullif(btrim(${hallOfFameEntries.displayName}), ''), ${users.name}) end`;

function toLevel(level: number | null) {
  return level === 1 || level === 2 || level === 3 ? level : null;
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
  r: Omit<ExperiencePostRow, "content">,
  userName: string,
): Omit<PublicExperiencePost, "content"> {
  return {
    id: r.id,
    userId: r.userId,
    userName,
    competitionTitle: r.competitionTitle ?? "",
    title: r.title,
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
      displayName: publicHallName, displayCollege: hallOfFameEntries.displayCollege,
      displayGrade: hallOfFameEntries.displayGrade, displayMajor: hallOfFameEntries.displayMajor,
      level: hallOfFameEntries.level, memberStatus: hallOfFameEntries.memberStatus,
      inductionYear: sql<number | null>`(
        SELECT m.event_year FROM hall_of_fame_milestone m
        WHERE m.entry_id = ${hallOfFameEntries.id} AND m.event_type = 'inducted'
        ORDER BY m.event_year, m.created_at, m.id LIMIT 1
      )`,
      photo: hallOfFameEntries.portraitKey, photoThumb: hallOfFameEntries.portraitThumbKey,
      consent: hallOfFameEntries.publicConsentAt,
      bio: publicHallBio,
      displayOrder: hallOfFameEntries.displayOrder,
      publicShowAvatar: userProfiles.publicShowAvatar,
      publicShowCollegeMajor: userProfiles.publicShowCollegeMajor,
      publicShowTitles: userProfiles.publicShowTitles,
    })
      .from(hallOfFameEntries).innerJoin(users, eq(users.id, hallOfFameEntries.userId))
      .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
      .where(publicHallMember).orderBy(asc(hallOfFameEntries.displayOrder), asc(hallOfFameEntries.id));
    return rows.map(row => ({
      id: row.id, userId: row.userId, userName: row.consent ? row.displayName : row.userName,
      userImage: row.publicShowAvatar === false ? null : row.consent ? row.photo : normalizeUploadPublicUrl(row.userImage),
      portraitUrl: row.consent && row.publicShowAvatar !== false ? normalizeUploadPublicUrl(row.photo) : null,
      portraitThumbUrl: row.consent && row.publicShowAvatar !== false ? normalizeUploadPublicUrl(row.photoThumb) : null,
      college: row.publicShowCollegeMajor === false ? null : row.consent ? row.displayCollege : row.college,
      tag: row.publicShowTitles === false ? "" : row.tag,
      bio: row.bio, displayOrder: row.displayOrder,
      level: row.level === 1 || row.level === 2 || row.level === 3 ? row.level : null,
      memberStatus: row.memberStatus,
      displayGrade: row.displayGrade,
      displayMajor: row.displayMajor,
      inductionYear: row.inductionYear ?? null,
    }));
  }
  return [...mockHallOfFame]
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map(mockHofToPublic);
}

async function assertDirectoryReady() {
  if (isDemoDataEnabled()) throw new Error("Hall of fame directory requires database.");
  const [incomplete] = await getDb().select({ id: hallOfFameEntries.id }).from(hallOfFameEntries)
    .innerJoin(users, eq(users.id, hallOfFameEntries.userId))
    .where(and(publicHallMember, or(isNull(hallOfFameEntries.level), isNull(hallOfFameEntries.memberStatus),
      sql`btrim(${publicHallName}) = ''`))).limit(1);
  if (incomplete) throw new Error("Hall of fame directory backfill incomplete.");
}

export async function getHallOfFameNames(): Promise<PublicHallOfFameNamesOverview> {
  await assertDirectoryReady();
  const rows = await getDb().select({
    id: hallOfFameEntries.id, userId: hallOfFameEntries.userId,
    displayName: publicHallName, level: hallOfFameEntries.level,
  }).from(hallOfFameEntries).innerJoin(users, eq(users.id, hallOfFameEntries.userId))
    .where(publicHallMember)
    .orderBy(asc(hallOfFameEntries.displayOrder), asc(publicHallName), asc(hallOfFameEntries.id));
  return { levels: HALL_OF_FAME_LEVEL_ORDER.map(level => {
    const members = rows.filter(row => row.level === level).map(({ id, userId, displayName }) => ({ id, userId, displayName }));
    return { level, name: getHallOfFameLevelMeta(level).name, totalCount: members.length, members };
  }) };
}

export async function getHallOfFameLevel(level: HallOfFameLevel): Promise<PublicHallOfFameLevelDetail> {
  await assertDirectoryReady();
  const rows = await getDb().select({
    id: hallOfFameEntries.id, userId: hallOfFameEntries.userId, displayName: publicHallName,
    memberStatus: hallOfFameEntries.memberStatus, displayOrder: hallOfFameEntries.displayOrder,
    tag: hallOfFameEntries.tag, displayGrade: hallOfFameEntries.displayGrade,
    displayCollege: hallOfFameEntries.displayCollege, displayMajor: hallOfFameEntries.displayMajor,
    awardProject: hallOfFameEntries.awardProject,
    consent: hallOfFameEntries.publicConsentAt, photo: hallOfFameEntries.portraitKey, thumb: hallOfFameEntries.portraitThumbKey,
    college: users.college, showAvatar: userProfiles.publicShowAvatar,
    showCollege: userProfiles.publicShowCollegeMajor, showTitles: userProfiles.publicShowTitles,
  }).from(hallOfFameEntries).innerJoin(users, eq(users.id, hallOfFameEntries.userId))
    .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
    .where(and(publicHallMember, eq(hallOfFameEntries.level, level)))
    .orderBy(asc(hallOfFameEntries.displayOrder), asc(publicHallName), asc(hallOfFameEntries.id));
  const members = rows.map(row => {
    if (!row.memberStatus) throw new Error("Hall of fame directory member is incomplete.");
    const college = row.showCollege !== false;
    const image = row.consent && row.showAvatar !== false;
    return {
      id: row.id, userId: row.userId, displayName: row.displayName,
      memberStatus: row.memberStatus, displayOrder: row.displayOrder,
      tag: row.showTitles === false ? "" : row.tag,
      displayGrade: college && row.consent ? row.displayGrade : null,
      displayCollege: college ? row.consent ? row.displayCollege : row.college : null,
      displayMajor: college && row.consent ? row.displayMajor : null,
      awardProject: row.consent ? row.awardProject : null,
      portraitUrl: image ? row.photo : null, portraitThumbUrl: image ? row.thumb : null,
    };
  });
  const serving = members.filter(row => row.memberStatus === "serving").length;
  const { name, description } = getHallOfFameLevelMeta(level);
  return { level, name, description, counts: { total: members.length, serving, honorary: members.length - serving }, members };
}

export async function listSiteTeamMembers() {
  if (isDemoDataEnabled()) return [];
  return getDb().select({
    key: siteTeamMembers.memberKey, userId: siteTeamMembers.userId,
    acceptsMessages: siteTeamMembers.acceptsMessages,
  }).from(siteTeamMembers).innerJoin(users, eq(users.id, siteTeamMembers.userId))
    .where(eq(users.status, "active")).orderBy(asc(siteTeamMembers.memberKey)).limit(100);
}

export async function getPublicProfile(
  userId: string,
): Promise<HallProfile | null> {
  const isUuid = UUID_RE.test(userId);

  if (!isDemoDataEnabled()) {
    if (!isUuid) return null;
    const db = getDb();
    const [row] = await db.select({
      entry: {
        id: hallOfFameEntries.id, publicConsentAt: hallOfFameEntries.publicConsentAt,
        portraitKey: hallOfFameEntries.portraitKey, portraitThumbKey: hallOfFameEntries.portraitThumbKey,
        displayCollege: hallOfFameEntries.displayCollege, displayGrade: hallOfFameEntries.displayGrade,
        displayMajor: hallOfFameEntries.displayMajor, displayOrder: hallOfFameEntries.displayOrder,
        tag: hallOfFameEntries.tag, bio: publicHallBio, level: hallOfFameEntries.level,
        memberStatus: hallOfFameEntries.memberStatus, awardProject: hallOfFameEntries.awardProject,
      },
      displayName: publicHallName,
      college: users.college, image: users.image,
      showCollege: userProfiles.publicShowCollegeMajor,
      showAvatar: userProfiles.publicShowAvatar, showTitles: userProfiles.publicShowTitles,
    }).from(hallOfFameEntries).innerJoin(users, eq(users.id, hallOfFameEntries.userId))
      .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
      .where(and(publicHallMember, eq(users.id, userId)));
    if (!row || !row.displayName.trim()) return null;
    const entry = row.entry;
    const consent = Boolean(entry.publicConsentAt);
    const showCollege = row.showCollege !== false;
    const showAvatar = row.showAvatar !== false;
    const image = showAvatar ? consent ? entry.portraitKey : normalizeUploadPublicUrl(row.image) : null;
    const college = showCollege ? consent ? entry.displayCollege : row.college : null;
    const grade = consent && showCollege ? entry.displayGrade : null;
    const major = consent && showCollege ? entry.displayMajor : null;
    const [dbPosts, history] = await Promise.all([
      getPublishedPostsForUser(userId),
      consent ? db.select().from(hallOfFameMilestones).where(eq(hallOfFameMilestones.entryId, entry.id))
        .orderBy(asc(hallOfFameMilestones.eventYear), asc(hallOfFameMilestones.createdAt), asc(hallOfFameMilestones.id)) : [],
    ]);

    return {
      id: userId, name: row.displayName, college, grade, major, image,
      hallOfFame: {
        id: entry.id, userId, userName: row.displayName, userImage: image, college,
        displayOrder: entry.displayOrder, tag: row.showTitles === false ? "" : entry.tag,
        bio: entry.bio, level: toLevel(entry.level), memberStatus: entry.memberStatus,
        displayName: row.displayName, displayGrade: grade, displayCollege: college, displayMajor: major,
        awardProject: consent ? entry.awardProject : null,
        portraitUrl: consent ? image : null, portraitThumbUrl: consent && showAvatar ? entry.portraitThumbKey : null,
        milestones: history.map(item => ({
          id: item.id, eventType: item.eventType, fromLevel: toLevel(item.fromLevel), toLevel: toLevel(item.toLevel)!,
          achievementYear: item.achievementYear, eventYear: item.eventYear, reason: item.reason,
        })),
      },
      experiencePosts: dbPosts.map(post => ({ ...dbToPublicPost(post, row.displayName), excerpt: post.excerpt })),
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
    experiencePosts: mockPosts.map(post => { const { content, ...summary } = mockToPublicPost(post); return { ...summary, excerpt: content.replace(/<[^>]*>/g, " ").slice(0, 120) }; }),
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
      return { ...dbToPublicPost(dbPost, userRow?.name ?? ""), content: dbPost.content };
    }
    return null;
  }

  const post = mockExperience.find(
    (p) => p.id === postId && p.userId === userId && p.isPublished,
  );
  return post ? mockToPublicPost(post) : null;
}

/** Exclude hidden fields before scoring. An editorial override makes the original biography private. */
export async function searchPublicHallOfFame(query: SearchQuery) {
  const limit = 5_000;
  const rows = await getDb().transaction(async tx => {
    await searchDeadline(tx, query)();
    return tx.select({
      id: hallOfFameEntries.id, userId: users.id, name: publicHallName,
      tag: sql<string>`CASE WHEN ${userProfiles.publicShowTitles} IS FALSE THEN '' ELSE ${hallOfFameEntries.tag} END`,
      college: sql<string | null>`CASE WHEN ${userProfiles.publicShowCollegeMajor} IS FALSE THEN NULL
        WHEN ${hallOfFameEntries.publicConsentAt} IS NOT NULL THEN ${hallOfFameEntries.displayCollege} ELSE ${users.college} END`,
      bio: publicHallBio,
    }).from(hallOfFameEntries).innerJoin(users, eq(users.id, hallOfFameEntries.userId))
      .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
      .where(and(publicHallMember, sql`btrim(${publicHallName}) <> ''`))
      .orderBy(asc(hallOfFameEntries.displayOrder), asc(hallOfFameEntries.id)).limit(limit + 1);
  }, { accessMode: "read only" });
  if (rows.length > limit) throw new SearchServiceError("SEARCH_NOT_READY", "公开名单超出搜索容量。");
  const order = new Map(rows.map((row, index) => [row.id, index]));
  return searchInMemory({ kind: "complete", items: rows }, query, {
    id: row => row.id, compare: (a, b) => order.get(a.id)! - order.get(b.id)!,
    fields: [
      { key: "name", weight: 5, text: row => row.name }, { key: "tag", weight: 3, text: row => row.tag },
      { key: "bio", weight: 1, text: row => row.bio }, { key: "college", weight: 1, text: row => row.college },
    ],
  });
}
