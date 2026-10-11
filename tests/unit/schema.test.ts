import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { generateDrizzleJson } from "drizzle-kit/api";
import * as schema from "@/lib/db/schema";
import * as usersDomain from "@/lib/db/schema/users";
import * as competitionDomain from "@/lib/db/schema/competitions";
import * as registrationDomain from "@/lib/db/schema/registrations";

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => [key, canonical(child)])) : value;

test("domain schema retains all baseline PostgreSQL metadata and shared object identities", () => {
  const snapshot = JSON.parse(JSON.stringify(generateDrizzleJson(schema))) as Record<string, unknown>;
  delete snapshot.id;
  delete snapshot.prevId;
  const tables = snapshot.tables as Record<string, { columns: Record<string, { type: string; notNull: boolean }> }>;
  assert.equal(tables["public.competition"].columns.search_text.type, "jsonb");
  assert.equal(tables["public.competition"].columns.search_text.notNull, false);
  delete tables["public.competition"].columns.search_text;
  assert.equal(tables["public.question"].columns.search_text.type, "jsonb");
  assert.equal(tables["public.question"].columns.search_text.notNull, false);
  delete tables["public.question"].columns.search_text;
  // Only the explicitly verified additive search column differs from the pre-split baseline.
  assert.equal(createHash("sha256").update(JSON.stringify(canonical(snapshot))).digest("hex"), "1d173544de0fe5cbdc8f3b2c548bc4bd4442d7b0b88a10213849473a39fef417");
  assert.equal(Object.keys(snapshot.tables as object).length, 37);
  assert.equal(Object.keys(snapshot.enums as object).length, 27);
  assert.equal(schema.users, usersDomain.users);
  assert.equal(schema.competitions, competitionDomain.competitions);
  assert.equal(schema.registrations, registrationDomain.registrations);
  assert.equal(schema.authSchema.usersTable, schema.users);
  assert.equal(schema.authSchema.accountsTable, schema.authAccounts);
  assert.equal(schema.authSchema.sessionsTable, schema.authSessions);
  assert.equal(schema.authSchema.verificationTokensTable, schema.authVerificationTokens);
});
