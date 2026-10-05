import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { graph, inspectSource } from "../../scripts/public-portal.mjs";
test("full SSR, config, CSS, type and re-export graph is closed", () => {
  assert.ok(graph().includes("src/lib/contracts/public-portal.ts"));
  assert.ok(graph().includes("src/styles/launch-ui-utils.css"));
});
test("rejects private imports through alias, re-export, literal dynamic import and type edge", () => {
  for (const code of [
    'import "@/server/repositories/homepage-repository";',
    'export * from "@/lib/auth/auth";',
    'const x = import("@/lib/db/client");',
    'type X = import("@/lib/storage/service").X;',
  ]) {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "competition-public-boundary-"));
    try {
      const sourceFiles = [...graph(), "public-portal/package.json", "public-portal/tsconfig.json", "public-portal/next.config.ts", "public-portal/postcss.config.mjs", "public-portal/src/app/page.tsx", "public-portal/src/app/layout.tsx", "public-portal/src/app/globals.css", "public-portal/src/lib/public-api.ts"];
      for (const source of sourceFiles) {
        const target = path.join(scratch, source);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(source, target);
      }
      fs.appendFileSync(path.join(scratch, "public-portal/src/app/page.tsx"), "\n" + code);
      assert.throws(() => graph(scratch), /Private module|Unresolved import/);
    } finally { assert.ok(scratch.startsWith(path.join(os.tmpdir(), "competition-public-boundary-"))); fs.rmSync(scratch, { recursive: true, force: true }); }
  }
});
test("rejects computed loading, Actions, private environment and credentials packages", () => {
  for (const code of ['const x=import(value);', 'const x=require(value);', '"use server";', 'const x=process.env.AUTH_SECRET;']) assert.throws(() => inspectSource("layout.tsx", code));
  assert.deepEqual(inspectSource("layout.tsx", 'export type { X } from "./safe";'), ["./safe"]);
});
