import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { PUBLIC_PORTAL_CONTRACT_VERSION, type PublicPortalResource } from "@/lib/contracts/public-portal";
import { getHomepagePortalData } from "@/server/repositories/homepage-repository";
import { countPublicCompetitions, listPublicCompetitionSummaries, type PublicCompetitionQuery } from "@/server/repositories/competition-repository";
import { getPublicAssetUrl } from "@/server/services/public-asset-service";

/** Read-only version check: no trigger or write; no auth, role or session fields.
 * Only public competition metadata and existing displayed-honor eligibility are read.
 * FAQ/body/attachments are deliberately absent from the list/home cache path.
 */
export async function getPublicPortalGeneration() {
  if (isDemoDataEnabled()) return "demo";
  const result = await getDb().execute<{ generation: string }>(sql`SELECT md5(
    coalesce((SELECT jsonb_agg(jsonb_build_array(id,status,updated_at,title,summary,category,department,
      registration_mode,competition_year,recognition,max_team_size,max_advisors,registration_start_at,
      registration_end_at,event_start_at,event_end_at,official_url,wechat_article_url,cta_type,cta_label_override)
      ORDER BY id)::text FROM competition WHERE status NOT IN ('draft','archived')), '[]') ||
    coalesce((SELECT jsonb_agg(jsonb_build_array(a.id,a.updated_at,a.user_id,u.name,a.image_url,a.image_thumb_url,
      a.image_large_url,a.competition_id,a.competition_title,a.award_level,a.display_order) ORDER BY a.id)::text
      FROM award_certificate a JOIN "user" u ON u.id=a.user_id WHERE a.status='approved' AND a.show_on_homepage), '[]') ||
    coalesce((SELECT jsonb_agg(jsonb_build_array(h.id,h.updated_at,h.user_id,h.tag,h.bio,h.admin_bio,h.display_order,
      u.name,u.image,u.college,p.public_show_avatar,p.public_show_college_major,p.public_show_titles) ORDER BY h.id)::text
      FROM hall_of_fame_entry h JOIN "user" u ON u.id=h.user_id LEFT JOIN user_profile p ON p.user_id=u.id
      WHERE h.status='active'), '[]')) AS generation`);
  if (!result.rows[0]) throw new Error("Public version unavailable.");
  return result.rows[0].generation;
}

export async function loadPublicPortalResource(resource: PublicPortalResource, query: PublicCompetitionQuery) {
  if (resource === "home") {
    const data = await getHomepagePortalData();
    const [awards,people] = await Promise.all([
      Promise.all(data.awardShowcaseEntries.map(async row => ({ ...row, imageUrl: await getPublicAssetUrl(row.imageUrl) ?? "" }))),
      Promise.all(data.hallOfFameEntries.map(async row => ({ ...row, userImage: await getPublicAssetUrl(row.userImage) }))),
    ]);
    return { ...data, awardShowcaseEntries: awards.filter(row => row.imageUrl), hallOfFameEntries: people };
  }
  if (resource === "generation") return null;
  const [competitions, total] = await Promise.all([listPublicCompetitionSummaries(query), countPublicCompetitions(query)]);
  return { competitions, total, limit: query.limit ?? 100, offset: query.offset ?? 0 };
}

const cachedResource = unstable_cache(async (_generation: string, resource: PublicPortalResource, serializedQuery: string) =>
  loadPublicPortalResource(resource, JSON.parse(serializedQuery)), ["public-portal-v1-zh-CN"], { revalidate: 60 });

export async function getCachedPublicPortalResource(resource: PublicPortalResource, query: PublicCompetitionQuery) {
  if (resource === "generation") return {
    version: PUBLIC_PORTAL_CONTRACT_VERSION, locale: "zh-CN" as const,
    generation: await getPublicPortalGeneration(), data: null,
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const generation = await getPublicPortalGeneration();
    const data = await cachedResource(generation, resource, JSON.stringify(query));
    if (generation === await getPublicPortalGeneration()) {
      return { version: PUBLIC_PORTAL_CONTRACT_VERSION, locale: "zh-CN" as const, generation, data };
    }
  }
  throw new Error("Public content changed during read.");
}
