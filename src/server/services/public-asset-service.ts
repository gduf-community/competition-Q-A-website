import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { normalizeUploadPublicUrl, normalizeUploadStorageKey } from "@/lib/storage/public-url";
import { parseUploadStorageKey, sanitizeSegment } from "@/lib/storage/storage-key";
import { resolveRichTextContent, type RichTextEntityType } from "@/lib/storage/rich-text";
import { clubsData } from "@/lib/data/clubs";

type AssetReference = {
  id: string; owner: string | null; bucket: string; version: string; eligible: boolean;
  images: (string | null)[]; content?: string; content_key?: string | null; entity?: RichTextEntityType;
}

async function getAwardAssetReferences(keys: { bucket: string; storageKey: string }[], approvedOnly = false) {
  if (!keys.length) return [];
  // Match complete keys in raw paths and URL values. Encoded characters other
  // than separators, Unicode whitespace and URL control characters need the JS parser.
  return (await getDb().execute<AssetReference>(sql`SELECT id::text,user_id::text AS owner,competition_id AS bucket,
    updated_at::text AS version,status='approved' AS eligible,
    ARRAY[image_url,image_thumb_url,image_large_url] AS images FROM award_certificate
    WHERE ${approvedOnly ? sql`status = 'approved' AND` : sql``}
      competition_id = ANY(${sql.param([...new Set(keys.map(key => key.bucket))])}::text[])
      AND EXISTS (
        SELECT 1 FROM unnest(ARRAY[image_url,image_thumb_url,image_large_url]) AS image(value)
        CROSS JOIN LATERAL (SELECT regexp_replace(replace(image.value, chr(92), '/'), '%2f', '/', 'gi') AS path) AS candidate
        WHERE candidate.path COLLATE "C" ~ '[^ -~]|%' OR EXISTS (
          SELECT 1 FROM regexp_split_to_table(candidate.path, '[?&=#+ ]+') AS token(value)
          WHERE ltrim(token.value, '/') = ANY(${sql.param(keys.map(key => key.storageKey))}::text[])
        )
      )`)).rows;
}

async function getHallPortraitReferences(keys: string[]) {
  if (!keys.length) return [];
  return (await getDb().execute<AssetReference>(sql`
    SELECT h.id::text, h.user_id::text AS owner, 'user-' || h.user_id AS bucket,
      concat(h.revision, ':', h.public_consent_at, ':', h.portrait_key, ':', h.portrait_thumb_key) AS version,
      true AS eligible, ARRAY[h.portrait_key, h.portrait_thumb_key] AS images
    FROM hall_of_fame_entry h JOIN "user" u ON u.id = h.user_id
    LEFT JOIN user_profile p ON p.user_id = h.user_id
    WHERE h.status = 'active' AND u.status = 'active' AND h.public_consent_at IS NOT NULL
      AND coalesce(p.public_show_avatar, true)
      AND (h.portrait_key = ANY(${sql.param(keys)}::text[]) OR h.portrait_thumb_key = ANY(${sql.param(keys)}::text[]))
  `)).rows;
}

/** A scope or a public directory is never a publication grant. Read current references. */
export async function getAssetReferences(storageKey: string): Promise<AssetReference[]> {
  const key = parseUploadStorageKey(storageKey);
  if (!key || key.scope === "registration" || key.scope === "rich_text" || isDemoDataEnabled()) return [];
  const db = getDb();
  let rows: AssetReference[] = [];
  if (key.scope === "award") {
    rows = await getAwardAssetReferences([key]);
  } else if (key.scope === "hall_portrait") {
    rows = await getHallPortraitReferences([key.storageKey]);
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
    let referenced = row.images.some(value => value && normalizeUploadStorageKey(normalizeUploadPublicUrl(value) ?? value) === key.storageKey);
    if (!referenced && row.entity) {
      const html = await resolveRichTextContent({ entityType: row.entity, entityId: row.id,
        storageKey: row.content_key, fallbackPlainText: row.content });
      referenced = [...html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].some(match =>
        normalizeUploadStorageKey(normalizeUploadPublicUrl(match[1].replace(/&amp;/g, "&")) ?? "") === key.storageKey);
    }
    if (referenced) matched.push(row);
  }
  return matched;
}

export async function getPublicAssetVersion(storageKey: string) {
  const key = parseUploadStorageKey(storageKey);
  if (!key || (!['avatar','experience_cover','hall_portrait'].includes(key.scope) && key.visibility === 'private')) return null;
  const references = (await getAssetReferences(storageKey)).filter(row => row.eligible);
  return publicAssetVersion(key.storageKey, references);
}

function publicAssetVersion(storageKey: string, references: AssetReference[]) {
  if (!references.length) return null;
  // All legitimate references participate: deleting one changes the old address even if another remains.
  return createHash("sha256").update(JSON.stringify([storageKey,
    references.map(row => [row.id,row.version,row.images,row.content_key,row.content]).sort((a,b) => String(a[0]).localeCompare(String(b[0])))]))
    .digest("hex");
}

function isStaticAsset(value: string) {
  return /^\/(?!\/|uploads(?:\/|$)|api(?:\/|$))/.test(value) && !value.includes('\\') && !value.split('/').includes('..');
}

function versionedAssetUrl(key: string, version: string | null) {
  return version ? `/api/portal/assets?key=${encodeURIComponent(key)}&version=${version}` : null;
}

export async function getPublicAssetUrl(value: string | null | undefined) {
  if (!value) return null;
  // Existing repository-owned static art remains part of the public build. No external source grants.
  if (isStaticAsset(value)) return value;
  const key = normalizeUploadStorageKey(normalizeUploadPublicUrl(value) ?? value);
  const version = await getPublicAssetVersion(key);
  return versionedAssetUrl(key, version);
}

/** Apply only to public DTOs after loading/caching. Private editors retain object-authorized URLs. */
export async function resolvePublicAssetUrls<T>(data: T): Promise<T> {
  const urls = new Map<string, string | null>();
  function visit(value: unknown, imageUrl: (value: string) => string, field = ""): unknown {
    if (typeof value === "string") {
      if (["imageUrl", "imageLargeUrl", "userImage", "image", "coverImage", "coverImages", "portraitUrl", "portraitThumbUrl"].includes(field)) return imageUrl(value);
      if (["description", "content"].includes(field)) {
        const replacements = new Map<string, string>();
        for (const match of value.matchAll(/<img\b[^>]*\bsrc="([^"]+)"[^>]*>/g)) {
          const url = imageUrl(match[1].replace(/&amp;/g, "&"));
          replacements.set(match[0], url ? match[0].replace(match[1], url.replace(/&/g, "&amp;")) : "");
        }
        return value.replace(/<img\b[^>]*\bsrc="([^"]+)"[^>]*>/g, tag => replacements.get(tag) ?? "");
      }
      return value;
    }
    if (Array.isArray(value)) {
      const mapped = value.map(item => visit(item, imageUrl, field));
      return field === "coverImages" ? mapped.filter(Boolean) : mapped;
    }
    if (value && typeof value === "object" && !(value instanceof Date)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item, imageUrl, key)]));
    return value;
  }
  // Collect first: recursive traversal must never start one database query per image.
  visit(data, value => { urls.set(value, null); return value; });
  const awards = new Map<string, AssetReference[]>();
  const portraits = new Map<string, AssetReference[]>();
  const keysByBucket = new Map<string, Map<string, { bucket: string; storageKey: string }>>();
  const other: string[] = [];
  for (const value of urls.keys()) {
    if (isStaticAsset(value)) { urls.set(value, value); continue; }
    const key = parseUploadStorageKey(normalizeUploadStorageKey(normalizeUploadPublicUrl(value) ?? value));
    if (key?.scope === "award" && key.visibility === "public") {
      awards.set(key.storageKey, []);
      const bucketKeys = keysByBucket.get(key.bucket) ?? new Map();
      bucketKeys.set(key.storageKey, key);
      keysByBucket.set(key.bucket, bucketKeys);
    } else if (key?.scope === "hall_portrait") {
      portraits.set(key.storageKey, []);
    } else {
      other.push(value);
    }
  }
  if (!isDemoDataEnabled()) {
    const portraitKeys = [...portraits.keys()];
    for (let offset = 0; offset < portraitKeys.length; offset += 100) {
      for (const row of await getHallPortraitReferences(portraitKeys.slice(offset, offset + 100))) {
        for (const key of new Set(row.images)) {
          if (key && parseUploadStorageKey(key)?.bucket === row.bucket) portraits.get(key)?.push(row);
        }
      }
    }
    const buckets = [...keysByBucket.values()];
    // Sequential, bounded SQL batches; include every legitimate reference for the existing hash.
    for (let offset = 0; offset < buckets.length; offset += 100) {
      const keys = buckets.slice(offset, offset + 100).flatMap(bucket => [...bucket.values()]);
      for (const row of await getAwardAssetReferences(keys, true)) {
        if (!row.eligible) continue;
        const keys = new Set(row.images.filter((image): image is string => Boolean(image)).map(image =>
          normalizeUploadStorageKey(normalizeUploadPublicUrl(image) ?? image)));
        for (const key of keys) {
          if (sanitizeSegment(row.bucket) === parseUploadStorageKey(key)?.bucket) awards.get(key)?.push(row);
        }
      }
    }
  }
  for (const value of urls.keys()) {
    const key = normalizeUploadStorageKey(normalizeUploadPublicUrl(value) ?? value);
    const references = awards.get(key) ?? portraits.get(key);
    if (references) urls.set(value, versionedAssetUrl(key, publicAssetVersion(key, references)));
  }
  // Other scopes may read rich text/storage too. At most two independent lookups per resolution.
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(2, other.length) }, async () => {
    while (next < other.length) {
      const value = other[next++];
      urls.set(value, await getPublicAssetUrl(value));
    }
  }));
  return visit(data, value => urls.get(value) ?? "") as T;
}
