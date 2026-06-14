import process from "node:process";

import { config as loadEnv } from "dotenv";
import pg from "pg";

const { Client } = pg;

loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function printHelp() {
  console.log(`
Usage:
  node scripts/merge-competitions-into-tracks.mjs \\
    --target <id|slug|title> \\
    --source <id|slug|title> [--source <id|slug|title> ...] \\
    [--title <merged title>] \\
    [--slug <merged slug>] \\
    [--summary <merged summary>] \\
    [--dry-run] \\
    [--delete-sources]

Examples:
  node scripts/merge-competitions-into-tracks.mjs \\
    --target "2026年第十六届全国大学生计算机应用能力与数字素养大赛:数据分析与可视化赛项" \\
    --source "2026年第十六届全国大学生计算机应用能力与数字素养大赛:人工智能应用基础赛项" \\
    --source "2026年第十六届全国大学生计算机应用能力与数字素养大赛:信息技术与素养赛项" \\
    --source "2026年第十六届全国大学生计算机应用能力与数字素养大赛:WPS AI智能办公赛项" \\
    --source "2026年第十六届全国大学生计算机应用能力与数字素养大赛:Microsoft Office智能办公赛项" \\
    --title "2026年第十六届全国大学生计算机应用能力与数字素养大赛" \\
    --slug "ncccu-digital-literacy-2026" \\
    --dry-run
`.trim());
}

function splitCsv(value) {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseArgs(argv) {
  const options = {
    target: "",
    sources: [],
    title: "",
    slug: "",
    summary: "",
    dryRun: false,
    deleteSources: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];

    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }

    if (arg === "--dry-run") {
      options.dryRun = true;
      continue;
    }

    if (arg === "--delete-sources") {
      options.deleteSources = true;
      continue;
    }

    if (
      arg === "--target" ||
      arg === "--title" ||
      arg === "--slug" ||
      arg === "--summary"
    ) {
      if (!next || next.startsWith("--")) {
        throw new Error(`Missing value for ${arg}.`);
      }
      if (arg === "--target") options.target = next.trim();
      if (arg === "--title") options.title = next.trim();
      if (arg === "--slug") options.slug = next.trim();
      if (arg === "--summary") options.summary = next.trim();
      index += 1;
      continue;
    }

    if (arg === "--source" || arg === "--sources") {
      if (!next || next.startsWith("--")) {
        throw new Error(`Missing value for ${arg}.`);
      }
      options.sources.push(...splitCsv(next));
      index += 1;
      continue;
    }

    throw new Error(`Unknown argument: ${arg}`);
  }

  return options;
}

function buildDatabaseUrl() {
  if (process.env.DATABASE_URL?.trim()) {
    const raw = process.env.DATABASE_URL.trim();
    try {
      new URL(raw);
      return raw;
    } catch {
      const schemeIndex = raw.indexOf("://");
      if (schemeIndex <= 0) {
        throw new Error("DATABASE_URL format is invalid.");
      }
      const prefix = raw.slice(0, schemeIndex + 3);
      const rest = raw.slice(schemeIndex + 3);
      const slashIndex = rest.indexOf("/");
      if (slashIndex < 0) {
        throw new Error("DATABASE_URL format is invalid.");
      }
      const authority = rest.slice(0, slashIndex);
      const dbPath = rest.slice(slashIndex + 1);
      const atIndex = authority.lastIndexOf("@");
      if (atIndex < 0) {
        throw new Error("DATABASE_URL is missing credentials.");
      }
      const rawAuth = authority.slice(0, atIndex);
      const host = authority.slice(atIndex + 1);
      const colonIndex = rawAuth.indexOf(":");
      if (colonIndex < 0) {
        throw new Error("DATABASE_URL is missing password.");
      }
      const rawUser = rawAuth.slice(0, colonIndex);
      const rawPassword = rawAuth.slice(colonIndex + 1);
      const user = encodeURIComponent(decodeURIComponent(rawUser));
      const password = encodeURIComponent(decodeURIComponent(rawPassword));
      return `${prefix}${user}:${password}@${host}/${dbPath}`;
    }
  }

  const host = process.env.PGHOST;
  const port = process.env.PGPORT;
  const database = process.env.PGDATABASE;
  const user = process.env.PGUSER;
  const password = process.env.PGPASSWORD ?? "";
  if (!host || !port || !database || !user) {
    throw new Error(
      "Database is not configured. Please set DATABASE_URL or PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD.",
    );
  }
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}`;
}

function uniqueStrings(values) {
  return [...new Set(values.map((item) => item.trim()).filter(Boolean))];
}

function deriveTrackName(title) {
  const normalized = title.trim();
  const colonIndex = Math.max(normalized.lastIndexOf("："), normalized.lastIndexOf(":"));
  if (colonIndex >= 0) {
    const suffix = normalized.slice(colonIndex + 1).trim();
    if (suffix) return suffix;
  }

  const dashIndex = Math.max(normalized.lastIndexOf(" - "), normalized.lastIndexOf(" – "));
  if (dashIndex >= 0) {
    const suffix = normalized.slice(dashIndex + 3).trim();
    if (suffix) return suffix;
  }

  return normalized;
}

function deriveMergedTitle(titles) {
  const prefixes = titles
    .map((title) => {
      const colonIndex = Math.max(title.lastIndexOf("："), title.lastIndexOf(":"));
      return colonIndex >= 0 ? title.slice(0, colonIndex).trim() : title.trim();
    })
    .filter(Boolean);

  if (prefixes.length === 0) return "";
  const [first, ...rest] = prefixes;
  return rest.every((item) => item === first) ? first : "";
}

function mergeTimelines(competitions) {
  const seen = new Set();
  const result = [];

  for (const competition of competitions) {
    const timeline = Array.isArray(competition.timeline_json)
      ? competition.timeline_json
      : [];
    for (const item of timeline) {
      const key = JSON.stringify(item);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(item);
    }
  }

  return result;
}

function mergeDescriptions(competitions, trackByCompetitionId) {
  const sections = [];
  for (const competition of competitions) {
    const trackName = trackByCompetitionId.get(competition.id) ?? competition.title;
    const body = String(competition.description ?? competition.summary ?? "").trim();
    if (!body) continue;
    sections.push(`【${trackName}】\n${body}`);
  }
  return sections.join("\n\n");
}

function pickDate(dates, mode) {
  const valid = dates.filter((item) => item instanceof Date && !Number.isNaN(item.getTime()));
  if (valid.length === 0) return null;
  const timestamps = valid.map((item) => item.getTime());
  const target = mode === "min" ? Math.min(...timestamps) : Math.max(...timestamps);
  return new Date(target);
}

async function resolveCompetition(client, identifier) {
  const trimmed = identifier.trim();
  let rows;

  if (UUID_PATTERN.test(trimmed)) {
    rows = (
      await client.query(`select * from competition where id = $1::uuid`, [trimmed])
    ).rows;
  } else {
    rows = (
      await client.query(
        `select * from competition where slug = $1 or title = $1 order by created_at desc`,
        [trimmed],
      )
    ).rows;
  }

  if (rows.length === 0) {
    throw new Error(`Competition not found: ${identifier}`);
  }
  if (rows.length > 1) {
    throw new Error(`Competition identifier is ambiguous: ${identifier}`);
  }
  return rows[0];
}

async function ensureTargetFormVersion(client, targetCompetition) {
  let form = (
    await client.query(
      `select * from registration_form where competition_id = $1::uuid limit 1`,
      [targetCompetition.id],
    )
  ).rows[0];

  if (!form) {
    form = (
      await client.query(
        `insert into registration_form (
          competition_id,
          status,
          apply_mode,
          max_team_size,
          current_version_id,
          created_by
        ) values (
          $1::uuid,
          'published',
          $2,
          $3,
          null,
          $4::uuid
        )
        returning *`,
        [
          targetCompetition.id,
          targetCompetition.registration_mode === "team" ? "team" : "individual",
          targetCompetition.registration_mode === "team"
            ? Math.max(2, Number(targetCompetition.max_team_size ?? 2))
            : 1,
          targetCompetition.created_by ?? null,
        ],
      )
    ).rows[0];
  }

  let version = null;
  if (form.current_version_id) {
    version = (
      await client.query(
        `select * from registration_form_version where id = $1::uuid limit 1`,
        [form.current_version_id],
      )
    ).rows[0];
  }

  if (!version) {
    version = (
      await client.query(
        `select * from registration_form_version
         where form_id = $1::uuid
         order by version_no desc
         limit 1`,
        [form.id],
      )
    ).rows[0];
  }

  if (!version) {
    version = (
      await client.query(
        `insert into registration_form_version (
          form_id,
          version_no,
          status,
          change_note,
          published_at,
          created_by
        ) values (
          $1::uuid,
          1,
          'active',
          'Merged competition default version',
          now(),
          $2::uuid
        )
        returning *`,
        [form.id, targetCompetition.created_by ?? null],
      )
    ).rows[0];

    await client.query(
      `insert into registration_form_field (
        form_version_id,
        field_key,
        label,
        field_type,
        scope,
        is_required,
        display_order,
        export_order,
        export_label
      ) values
      ($1::uuid, 'applicant_name', 'Applicant Name', 'text', 'registration', true, 1, 1, 'Applicant Name'),
      ($1::uuid, 'college', 'College', 'text', 'registration', true, 2, 2, 'College'),
      ($1::uuid, 'major', 'Major', 'text', 'registration', true, 3, 3, 'Major'),
      ($1::uuid, 'grade', 'Grade', 'text', 'registration', true, 4, 4, 'Grade')
      on conflict do nothing`,
      [version.id],
    );
  }

  await client.query(
    `update registration_form
     set current_version_id = $2::uuid,
         status = 'published',
         updated_at = now()
     where id = $1::uuid`,
    [form.id, version.id],
  );

  return version.id;
}

function assertCompetitionModes(competitions) {
  const modes = uniqueStrings(competitions.map((item) => item.registration_mode));
  if (modes.length > 1) {
    throw new Error(
      `Registration modes are inconsistent and cannot be merged into one competition: ${modes.join(", ")}`,
    );
  }
}

function assertSourceSubTracksAreFlat(sources) {
  const offenders = sources.filter(
    (item) => Array.isArray(item.sub_tracks_json) && item.sub_tracks_json.length > 0,
  );
  if (offenders.length > 0) {
    throw new Error(
      `These source competitions already contain sub tracks and cannot be merged safely: ${offenders
        .map((item) => item.title)
        .join(" | ")}`,
    );
  }
}

async function withTransaction(client, callback) {
  await client.query("begin");
  try {
    const result = await callback();
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  if (!options.target) {
    throw new Error("--target is required.");
  }

  if (options.sources.length === 0) {
    throw new Error("At least one --source is required.");
  }

  const client = new Client({
    connectionString: buildDatabaseUrl(),
    ssl:
      process.env.PG_SSL === "1" || process.env.PG_SSL === "true"
        ? { rejectUnauthorized: false }
        : false,
  });

  await client.connect();

  try {
    const summary = await withTransaction(client, async () => {
      const target = await resolveCompetition(client, options.target);
      const sources = [];
      for (const identifier of options.sources) {
        const source = await resolveCompetition(client, identifier);
        sources.push(source);
      }

      const seenIds = new Set([target.id]);
      for (const source of sources) {
        if (seenIds.has(source.id)) {
          throw new Error(`Duplicate competition detected in target/source list: ${source.title}`);
        }
        seenIds.add(source.id);
      }

      const allCompetitions = [target, ...sources];
      assertCompetitionModes(allCompetitions);
      assertSourceSubTracksAreFlat(sources);

      const trackByCompetitionId = new Map();
      const derivedTracks = [];
      for (const competition of allCompetitions) {
        const trackName = deriveTrackName(competition.title);
        trackByCompetitionId.set(competition.id, trackName);
        derivedTracks.push(trackName);
      }

      const uniqueTracks = uniqueStrings([
        ...(Array.isArray(target.sub_tracks_json) ? target.sub_tracks_json : []),
        ...derivedTracks,
      ]);
      if (uniqueTracks.length !== allCompetitions.length) {
        throw new Error(
          `Track names are not unique after derivation: ${uniqueTracks.join(", ")}`,
        );
      }

      const mergedTitle = options.title || deriveMergedTitle(allCompetitions.map((item) => item.title)) || target.title;
      const mergedSlug = options.slug || target.slug;
      const mergedSummary = options.summary || target.summary;
      const mergedDescription = mergeDescriptions(allCompetitions, trackByCompetitionId);
      const mergedHighlights = uniqueStrings(
        allCompetitions.flatMap((item) =>
          Array.isArray(item.highlights_json) ? item.highlights_json : [],
        ),
      );
      const mergedRelatedQuestions = uniqueStrings(
        allCompetitions.flatMap((item) =>
          Array.isArray(item.related_questions_json) ? item.related_questions_json : [],
        ),
      );
      const mergedTimeline = mergeTimelines(allCompetitions);
      const mergedRegistrationStartAt = pickDate(
        allCompetitions.map((item) => item.registration_start_at),
        "min",
      );
      const mergedRegistrationEndAt = pickDate(
        allCompetitions.map((item) => item.registration_end_at),
        "max",
      );
      const mergedEventStartAt = pickDate(
        allCompetitions.map((item) => item.event_start_at),
        "min",
      );
      const mergedEventEndAt = pickDate(
        allCompetitions.map((item) => item.event_end_at),
        "max",
      );
      const mergedMaxTeamSize =
        target.registration_mode === "team"
          ? Math.max(...allCompetitions.map((item) => Number(item.max_team_size ?? 2)), 2)
          : 1;

      const targetFormVersionId = await ensureTargetFormVersion(client, {
        ...target,
        max_team_size: mergedMaxTeamSize,
      });

      const affectedCompetitionIds = allCompetitions.map((item) => item.id);
      const sourceCompetitionIds = sources.map((item) => item.id);
      const summaryCounts = {};

      const targetUpdate = await client.query(
        `update competition
         set title = $2,
             slug = $3,
             summary = $4,
             description = $5,
             description_storage_key = null,
             highlights_json = $6::jsonb,
             sub_tracks_json = $7::jsonb,
             timeline_json = $8::jsonb,
             related_questions_json = $9::jsonb,
             registration_mode = $10,
             max_team_size = $11,
             registration_start_at = $12,
             registration_end_at = $13,
             event_start_at = $14,
             event_end_at = $15,
             updated_at = now()
         where id = $1::uuid`,
        [
          target.id,
          mergedTitle,
          mergedSlug,
          mergedSummary,
          mergedDescription,
          JSON.stringify(mergedHighlights),
          JSON.stringify(uniqueTracks),
          JSON.stringify(mergedTimeline),
          JSON.stringify(mergedRelatedQuestions),
          target.registration_mode,
          mergedMaxTeamSize,
          mergedRegistrationStartAt,
          mergedRegistrationEndAt,
          mergedEventStartAt,
          mergedEventEndAt,
        ],
      );
      summaryCounts.targetCompetitionUpdated = targetUpdate.rowCount ?? 0;

      const targetFormUpdate = await client.query(
        `update registration_form
         set apply_mode = $2,
             max_team_size = $3,
             status = 'published',
             updated_at = now()
         where competition_id = $1::uuid`,
        [target.id, target.registration_mode, mergedMaxTeamSize],
      );
      summaryCounts.targetFormUpdated = targetFormUpdate.rowCount ?? 0;

      for (const competition of allCompetitions) {
        const trackName = trackByCompetitionId.get(competition.id);
        const registrationIds = (
          await client.query(
            `select id
             from registration
             where competition_id = $1::uuid`,
            [competition.id],
          )
        ).rows.map((row) => row.id);

        if (registrationIds.length === 0) continue;

        const revisionUpdate = await client.query(
          `update registration_revision
           set form_version_id = $2::uuid,
               payload_snapshot_json = jsonb_set(
                 coalesce(payload_snapshot_json, '{}'::jsonb),
                 '{selectedSubTrack}',
                 to_jsonb($3::text),
                 true
               )
           where registration_id = any($1::uuid[])`,
          [registrationIds, targetFormVersionId, trackName],
        );

        const registrationUpdate = await client.query(
          `update registration
           set competition_id = $2::uuid,
               form_version_id = $3::uuid,
               payload_json = jsonb_set(
                 coalesce(payload_json, '{}'::jsonb),
                 '{selectedSubTrack}',
                 to_jsonb($4::text),
                 true
               ),
               updated_at = now()
           where id = any($1::uuid[])`,
          [registrationIds, target.id, targetFormVersionId, trackName],
        );

        summaryCounts.registrationRevisionUpdated =
          (summaryCounts.registrationRevisionUpdated ?? 0) + (revisionUpdate.rowCount ?? 0);
        summaryCounts.registrationUpdated =
          (summaryCounts.registrationUpdated ?? 0) + (registrationUpdate.rowCount ?? 0);
      }

      if (sourceCompetitionIds.length > 0) {
        const movedTables = [
          ["competition_notice", "competition_id", "noticesMoved"],
          ["competition_attachment", "competition_id", "attachmentsMoved"],
          ["competition_faq", "competition_id", "faqsMoved"],
          ["competition_status_log", "competition_id", "statusLogsMoved"],
          ["question", "competition_id", "questionsMoved"],
        ];

        for (const [table, column, counterKey] of movedTables) {
          const result = await client.query(
            `update ${table}
             set ${column} = $1::uuid
             where ${column} = any($2::uuid[])`,
            [target.id, sourceCompetitionIds],
          );
          summaryCounts[counterKey] = result.rowCount ?? 0;
        }

        const activeRoleInsert = await client.query(
          `insert into role_assignment (
             user_id,
             role,
             scope_type,
             competition_id,
             granted_by,
             expires_at,
             created_at,
             revoked_at
           )
           select distinct
             user_id,
             role,
             scope_type,
             $1::uuid,
             granted_by,
             expires_at,
             created_at,
             revoked_at
           from role_assignment
           where scope_type = 'competition'
             and revoked_at is null
             and competition_id = any($2::uuid[])
           on conflict do nothing`,
          [target.id, sourceCompetitionIds],
        );

        const revokedRoleUpdate = await client.query(
          `update role_assignment
           set competition_id = $1::uuid
           where scope_type = 'competition'
             and revoked_at is not null
             and competition_id = any($2::uuid[])`,
          [target.id, sourceCompetitionIds],
        );

        const activeRoleDelete = await client.query(
          `delete from role_assignment
           where scope_type = 'competition'
             and revoked_at is null
             and competition_id = any($1::uuid[])`,
          [sourceCompetitionIds],
        );

        summaryCounts.roleAssignmentsInserted = activeRoleInsert.rowCount ?? 0;
        summaryCounts.roleAssignmentsRevokedUpdated = revokedRoleUpdate.rowCount ?? 0;
        summaryCounts.roleAssignmentsDeleted = activeRoleDelete.rowCount ?? 0;
      }

      const textCompetitionIds = affectedCompetitionIds.map((item) => String(item));

      const experienceUpdate = await client.query(
        `update experience_post
         set competition_id = $1,
             competition_title = $2,
             updated_at = now()
         where competition_id = any($3::text[])`,
        [target.id, mergedTitle, textCompetitionIds],
      );
      summaryCounts.experiencePostsUpdated = experienceUpdate.rowCount ?? 0;

      const awardUpdate = await client.query(
        `update award_certificate
         set competition_id = $1,
             competition_title = $2,
             updated_at = now()
         where competition_id = any($3::text[])`,
        [target.id, mergedTitle, textCompetitionIds],
      );
      summaryCounts.awardsUpdated = awardUpdate.rowCount ?? 0;

      if (options.deleteSources && sourceCompetitionIds.length > 0) {
        const deleteResult = await client.query(
          `delete from competition where id = any($1::uuid[])`,
          [sourceCompetitionIds],
        );
        summaryCounts.sourceCompetitionsDeleted = deleteResult.rowCount ?? 0;
      }

      if (options.dryRun) {
        await client.query("rollback");
      } else {
        await client.query("commit");
      }

      return {
        dryRun: options.dryRun,
        targetId: target.id,
        mergedTitle,
        mergedSlug,
        tracks: uniqueTracks,
        deletedSources: options.deleteSources ? sourceCompetitionIds.length : 0,
        counters: summaryCounts,
      };
    });

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await client.end();
  }
}

main().catch(async (error) => {
  console.error("[merge-competitions-into-tracks] failed");
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
