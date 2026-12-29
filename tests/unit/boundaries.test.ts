import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

test("API boundary CLI rejects Web implementations and architectural regressions", () => {
  const fixtures: Array<{ files: Record<string, string>; expected: string | null }> = [
    { files: { "lib/auth/session.ts": 'export const load = () => import("./auth");', "lib/auth/auth.ts": 'export * from "@/lib/auth/session";' }, expected: "runtime dependency cycle" },
    { files: { "lib/auth/session.ts": 'import "./operator-session"; export type SessionUser = object;', "lib/auth/operator-session.ts": 'import type { SessionUser } from "./session";' }, expected: null },
    { files: { "view.ts": '"use client"; import type { Row } from "./helper";', "helper.ts": 'export type { Row } from "@/server/repositories/rows";', "server/repositories/rows.ts": "export type Row = string;" }, expected: "client graph" },
    { files: { "view.ts": '"use client"; import type { Row } from "@/server/repositories/rows";', "server/repositories/rows.ts": "export type Row = string;" }, expected: "client graph" },
    { files: { "view.ts": '"use client"; import "./helper";', "helper.ts": 'export * from "./lib/db/client";', "lib/db/client.ts": "" }, expected: "client graph" },
    { files: { "server/repositories/rows.ts": 'import "../services/content";', "server/services/content.ts": "" }, expected: "upper service" },
    { files: { "server/repositories/rows.ts": 'import { storeRichTextContent as save } from "@/lib/storage/rich-text";', "lib/storage/rich-text.ts": "" }, expected: "must not write objects" },
    { files: { "view.ts": 'import { data, type Row } from "@/lib/mock-data";', "lib/mock-data.ts": "" }, expected: "business types" },
    { files: { "lib/security/header-policy.ts": 'import "../helper";', "lib/helper.ts": 'const fs = import("node:fs");' }, expected: "runtime I/O" },
    { files: { "server/errors/club-errors.ts": 'import { NextResponse } from "next/server";' }, expected: "HTTP adapters" },
    { files: { "view.ts": '"use client"; import { save } from "./actions/save"; import type { Row } from "./lib/contracts/rows";', "actions/save.ts": '"use server"; import "../server/db"; export async function save() {}', "server/db.ts": 'import "node:fs";', "lib/contracts/rows.ts": 'export type Row = string;' }, expected: "client graph" },
    { files: { "app/page.tsx": "export default function Page() { return null; }" }, expected: "Web route" },
    { files: { "helper.js": '"use client";' }, expected: "client graph" },
    { files: { "helper.ts": '"use server"; export async function save() {}' }, expected: "Server Action" },
    { files: { "server/services/query.ts": 'import type { Row } from "@/lib/contracts/rows";', "lib/contracts/rows.ts": "export type Row = string;" }, expected: null },
  ];
  fixtures.push({ files: { "server/services/query.ts": 'import type { Row } from "@/components/admin/view";', "components/admin/view.ts": 'export type Row = string;' }, expected: "must not import UI" });
  for (const call of ["import", "require"]) {
    for (const quote of ['"', "`"]) {
      const load = (value: string) => `${call}(${quote}${value}${quote})`;
      fixtures.push(
        { files: { "view.ts": '"use client"; import "./helper";', "helper.ts": `export const rows = ${load("@/server/repositories/rows")};`, "server/repositories/rows.ts": "" }, expected: "client graph" },
        { files: { "server/repositories/rows.ts": `export const content = ${load("../services/content")};`, "server/services/content.ts": "" }, expected: "upper service" },
        { files: { "lib/security/header-policy.ts": 'import "../helper";', "lib/helper.ts": `export const fs = ${load("node:fs")};` }, expected: "runtime I/O" },
      );
    }
  }
  for (const fixture of fixtures) {
    const root = mkdtempSync(path.join(tmpdir(), "competition-boundary-"));
    try {
      for (const [file, content] of Object.entries(fixture.files)) {
        const target = path.join(root, file);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, content);
      }
      const result = spawnSync(process.execPath, ["scripts/check-boundaries.mjs", root], { encoding: "utf8" });
      assert.equal(result.status, fixture.expected ? 1 : 0, result.stderr);
      if (fixture.expected) assert.ok(result.stderr.includes(fixture.expected), result.stderr);
    } finally {
      if (path.dirname(root) !== path.resolve(tmpdir()) || !path.basename(root).startsWith("competition-boundary-")) throw new Error("Unexpected fixture cleanup target");
      rmSync(root, { recursive: true, force: true });
    }
  }
});
