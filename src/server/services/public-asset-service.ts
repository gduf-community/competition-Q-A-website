import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { normalizeUploadStorageKey } from "@/lib/storage/public-url";
import { parseUploadStorageKey, sanitizeSegment } from "@/lib/storage/storage-key";
import { resolveRichTextContent, type RichTextEntityType } from "@/lib/storage/rich-text";
import { clubsData } from "@/lib/data/clubs";

type AssetReference = {
  id: string; owner: string | null; bucket: string; version: string; eligible: boolean;
  images: (string | null)[]; content?: string; content_key?: string | null; entity?: RichTextEntityType;
}

/** A scope or a public directory is never a publication grant. Read current references. */
export async function getAssetReferences(storageKey: string): Promise<AssetReference[]> {
  const key = parseUploadStorageKey(storageKey);
  if (!key || key.scope === "registration" || key.scope === "rich_text" || isDemoDataEnabled()) return [];
  const db = getDb();
  let rows: AssetReference[] = [];
  if (key.scope === "award") {
    rows = (await db.execute<AssetReference>(sql`SELECT id::text,user_id::text AS owner,competition_id AS bucket,
      updated_at::text AS version,status='approved' AS eligible,
      ARRAY[image_url,image_thumb_url,image_large_url] AS images FROM award_certificate
      WHERE competition_id=${key.bucket}`)).rows;
  } else if (key.scope === "club") {
    if (!clubsData.some(club => club.id === key.bucket)) return [];
    rows = (await db.execute<AssetReference>(sql`SELECT id::text,author_id::text AS owner,club_slug AS bucket,
      updated_at::text AS version,status='published' AND archived_at IS NULL AS eligible,
      ARRAY[cover_image] || ARRAY(SELECT jsonb_array_elements_text(cover_images_json)) AS images,
      content,content_storage_key AS content_key,'club_content' AS entity FROM club_content WHERE club_slug=${key.bucket}`)).rows;
  } else if (key.scope === "competition") {
    rows = (await db.execute<AssetReference>(sql`SELECT c.id::text,c.created_by::text AS owner,c.id::text AS bucket,
      c.updated_at::text AS version,c.status NOT IN ('draft','archived') AS eligible,
      ARRAY(SELECT storage_key FROM competition_attachment WHERE competition_id=c.id AND visibility='public') AS images,
      description AS content,description_storage_key AS content_key,'competition' AS entity
      FROM competition c WHERE c.id::text=${key.bucket}`)).rows;
  } else if (key.scope === "notice") {
    rows = (await db.execute<AssetReference>(sql`SELECT n.id::text,n.created_by::text AS owner,n.competition_id::text AS bucket,
      n.updated_at::text AS version,n.status='published' AND (n.expires_at IS NULL OR n.expires_at>now()) AS eligible,
      ARRAY[]::text[] AS images,n.content,n.content_storage_key AS content_key,'notice' AS entity
      FROM competition_notice n WHERE n.competition_id::text=${key.bucket}`)).rows;
  } else if (key.scope === "avatar") {
    rows = (await db.execute<AssetReference>(sql`SELECT u.id::text,u.id::text AS owner,'user-'||u.id AS bucket,
      concat(u.image,p.public_show_avatar,h.status) AS version,
      h.status='active' AND coalesce(p.public_show_avatar,true) AS eligible,ARRAY[u.image] AS images
      FROM "user" u LEFT JOIN user_profile p ON p.user_id=u.id LEFT JOIN hall_of_fame_entry h ON h.user_id=u.id
      WHERE 'user-'||u.id=${key.bucket}`)).rows;
  } else if (key.scope === "experience_cover") {
    rows = (await db.execute<AssetReference>(sql`SELECT id::text,user_id::text AS owner,'user-'||user_id AS bucket,
      updated_at::text AS version,status='published' AS eligible,ARRAY[cover_image] AS images
      FROM experience_post WHERE 'user-'||user_id=${key.bucket}`)).rows;
  }
  const matched: AssetReference[] = [];
  for (const row of rows) {
    if (sanitizeSegment(row.bucket) !== key.bucket) continue;
    let referenced = row.images.some(value => value && normalizeUploadStorageKey(value) === key.storageKey);
    if (!referenced && row.entity) {
      const html = await resolveRichTextContent({ entityType: row.entity, entityId: row.id,
        storageKey: row.content_key, fallbackPlainText: row.content });
      referenced = [...html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].some(match =>
        normalizeUploadStorageKey(match[1].replace(/&amp;/g, "&")) === key.storageKey);
    }
    if (referenced) matched.push(row);
  }
  return matched;
}

export async function getPublicAssetVersion(storageKey: string) {
  const key = parseUploadStorageKey(storageKey);
  if (!key || (!['avatar','experience_cover'].includes(key.scope) && key.visibility === 'private')) return null;
  const references = (await getAssetReferences(storageKey)).filter(row => row.eligible);
  if (!references.length) return null;
  // All legitimate references participate: deleting one changes the old address even if another remains.
  return createHash("sha256").update(JSON.stringify([key.storageKey,
    references.map(row => [row.id,row.version,row.images,row.content_key,row.content]).sort((a,b) => String(a[0]).localeCompare(String(b[0])))]))
    .digest("hex");
}

export async function getPublicAssetUrl(value: string | null | undefined) {
  if (!value) return null;
  // Existing repository-owned static art remains part of the public build. No external source grants.
  if (/^\/(?!\/|uploads(?:\/|$)|api(?:\/|$))/.test(value) && !value.includes('\\') && !value.split('/').includes('..')) return value;
  const key = normalizeUploadStorageKey(value);
  const version = await getPublicAssetVersion(key);
  return version ? `/api/portal/assets?key=${encodeURIComponent(key)}&version=${version}` : null;
}
