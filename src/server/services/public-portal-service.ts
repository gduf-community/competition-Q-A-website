import { unstable_cache } from "next/cache";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";

type PublicResource = "homepage" | "competitions" | "hall-of-fame" | "awards" | "clubs";

/** Current publication metadata only: session/identity/permissions are never cache inputs. */
export async function getPublicPortalGeneration(resource: PublicResource) {
  if (isDemoDataEnabled()) return "demo";
  const parts: SQL[] = [];
  if (["homepage", "competitions", "awards"].includes(resource)) parts.push(sql`coalesce((SELECT jsonb_agg(jsonb_build_array(id,status,updated_at,title,summary,category,department,
    registration_mode,competition_year,recognition,max_team_size,max_advisors,registration_start_at,
    registration_end_at,event_start_at,event_end_at,official_url,wechat_article_url,cta_type,cta_label_override,
    registration_end_at > CURRENT_TIMESTAMP,event_end_at > CURRENT_TIMESTAMP)
    ORDER BY id)::text FROM competition WHERE status NOT IN ('draft','archived')), '[]')`);
  if (["homepage", "awards"].includes(resource)) parts.push(sql`coalesce((SELECT jsonb_agg(jsonb_build_array(a.id,a.updated_at,a.user_id,u.name,a.image_url,a.image_thumb_url,a.image_large_url,
    a.competition_id,a.competition_title,a.award_level,a.display_order,a.show_on_homepage,a.created_at) ORDER BY a.id)::text
    FROM award_certificate a JOIN "user" u ON u.id=a.user_id WHERE a.status='approved'), '[]')`);
  if (["homepage", "hall-of-fame"].includes(resource)) parts.push(sql`coalesce((SELECT jsonb_agg(jsonb_build_array(h.id,h.updated_at,h.user_id,h.tag,h.bio,h.admin_bio,h.display_order,
    u.name,u.image,u.college,p.public_show_avatar,p.public_show_college_major,p.public_show_titles) ORDER BY h.id)::text
    FROM hall_of_fame_entry h JOIN "user" u ON u.id=h.user_id LEFT JOIN user_profile p ON p.user_id=u.id WHERE h.status='active'), '[]')`);
  if (resource === "clubs") {
    parts.push(sql`coalesce((SELECT jsonb_agg(jsonb_build_array(id,club_slug,content_type,title,revision,updated_at,cover_image,cover_images_json,content_storage_key,
      recruitment_start_at,recruitment_end_at,event_start_at,event_end_at,event_location,registration_url,published_at,created_at) ORDER BY id)::text
      FROM club_content WHERE status='published' AND archived_at IS NULL), '[]')`);
    parts.push(sql`coalesce((SELECT jsonb_agg(jsonb_build_array(id,club_slug,contact_type,label,value,display_order,updated_at) ORDER BY id)::text FROM club_contact), '[]')`);
  }
  const result = await getDb().execute<{generation: string}>(sql`SELECT md5(${sql.join(parts, sql` || `)}) AS generation`);
  if (!result.rows[0]) throw new Error("Public version unavailable.");
  return result.rows[0].generation;
}

/** Call only with a validated public query and public DTO loader. Audit stays outside this cache. */
export async function getCachedPublicPortalResource<T>(resource: PublicResource, query: object, load: () => Promise<T>): Promise<T> {
  if (isDemoDataEnabled()) return load();
  for (let attempt=0; attempt<2; attempt++) {
    const generation=await getPublicPortalGeneration(resource);
    const data=await unstable_cache(load, ["public-api-v2", resource, generation, JSON.stringify(query)], {revalidate:60})();
    if (generation === await getPublicPortalGeneration(resource)) return data;
  }
  throw new Error("Public content changed during read.");
}
