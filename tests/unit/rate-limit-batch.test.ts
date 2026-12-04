import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import type * as rateLimit from "@/lib/security/rate-limit";

const source = ts.transpileModule(readFileSync(new URL("../../src/lib/security/rate-limit.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function fixture(env: Record<string, string | undefined> = {
  NODE_ENV: "production", UPSTASH_REDIS_REST_URL: "http://fixture.invalid/", UPSTASH_REDIS_REST_TOKEN: "synthetic-token",
}) {
  const requests: { url: string; options: RequestInit; commands: Array<Array<string | number>> }[] = [];
  let response = () => Response.json([{ result: [0, 0] }]);
  const mod = { exports: {} };
  new Function("module", "exports", "fetch", "process", source)(mod, mod.exports,
    async (url: string, options: RequestInit) => {
      requests.push({ url, options, commands: JSON.parse(String(options.body)) });
      return response();
    }, { env });
  return { api: mod.exports as typeof rateLimit, requests, reply: (next: () => Response) => { response = next; } };
}

const dimensions = () => [
  { namespace: " auth:login:ip-email ", key: " pair ", limit: 5, windowMs: 600_000, message: "pair blocked" },
  { namespace: "auth:login:ip", key: "ip", limit: 30, windowMs: 600_000, message: "IP blocked" },
  { namespace: "auth:login:email", key: "email", limit: 10, windowMs: 600_000, message: "email blocked" },
];

test("login dimensions share exactly one REST call and preserve ordered keys, windows and thresholds", async () => {
  const f = fixture();
  await f.api.enforceRateLimits(dimensions());
  assert.equal(f.requests.length, 1);
  const [{ url, options, commands }] = f.requests;
  assert.equal(url, "http://fixture.invalid/pipeline"); assert.equal(options.method, "POST");
  assert.equal(new Headers(options.headers).get("authorization"), "Bearer synthetic-token");
  assert.equal(commands.length, 1); assert.equal(commands[0][0], "EVAL"); assert.equal(commands[0][2], 3);
  assert.deepEqual(commands[0].slice(3), ["auth:login:ip-email:pair", "auth:login:ip:ip", "auth:login:email:email", 600_000, 5, 600_000, 30, 600_000, 10]);
  await f.api.enforceRateLimits(dimensions()); assert.equal(f.requests.length, 2, "a warm-window check still takes only one call");
  await f.api.enforceRateLimits([]); assert.equal(f.requests.length, 2);
});

test("the first rejected dimension controls the message and retry budget without a second request", async () => {
  for (let index = 0; index < 3; index++) {
    const f = fixture(); f.reply(() => Response.json([{ result: [index + 1, 45_000] }]));
    await assert.rejects(f.api.enforceRateLimits(dimensions()), error => {
      assert.ok(error instanceof f.api.RateLimitExceededError);
      assert.equal(error.message, dimensions()[index].message);
      assert.equal(error.retryAfterSeconds, 45);
      return true;
    });
    assert.equal(f.requests.length, 1);
  }
});

test("batch limits reject missing required production configuration and backend/invalid replies", async () => {
  const absent = fixture({ NODE_ENV: "production" });
  await assert.rejects(absent.api.enforceRateLimits([{ ...dimensions()[0], requireDistributedInProduction: true }]), absent.api.RateLimitConfigurationError);
  assert.equal(absent.requests.length, 0);
  for (const makeResponse of [
    () => new Response(null, { status: 503 }),
    () => Response.json([{ error: "synthetic Redis failure" }]),
    () => Response.json([{ result: [] }]),
    () => Response.json([{ result: [4, 1000] }]),
    () => Response.json([{ result: ["1", 1000] }]),
    () => Response.json([{ result: [1, 0] }]),
  ]) {
    const f = fixture(); f.reply(makeResponse);
    await assert.rejects(f.api.enforceRateLimits(dimensions())); assert.equal(f.requests.length, 1);
  }
});

test("local fallback keeps the existing ordered short circuit and reset behavior", async () => {
  const f = fixture({ NODE_ENV: "test" });
  const inputs = dimensions().map(dimension => ({ ...dimension, limit: 1 }));
  await f.api.enforceRateLimits(inputs);
  await assert.rejects(f.api.enforceRateLimits(inputs), /pair blocked/);
  // A rejected first dimension must not increment the later IP dimension.
  await f.api.enforceRateLimit({ ...inputs[1], limit: 2 });
  await f.api.resetRateLimit(inputs[0]);
  await assert.rejects(f.api.enforceRateLimits(inputs), /IP blocked/);
  assert.equal(f.requests.length, 0);
});
