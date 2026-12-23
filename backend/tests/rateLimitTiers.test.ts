// Copyright 2024 VoteChain Contributors
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * Tests for per-tier rate-limit behavior (#621).
 *
 * Covers:
 *  - Each tier's request limit allows N requests then returns 429
 *  - 429 response includes a Retry-After header
 *  - Tier upgrade (anon → api_key) reflects immediately because the counter
 *    is scoped per tier-id (IP vs key ID), not shared
 *
 * Redis is replaced with an in-memory Map-backed mock so no real Redis
 * instance is needed.  Config limits are overridden to small values so each
 * test is fast.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ---------------------------------------------------------------------------
// In-memory Redis mock  (same pattern as apiKey.test.ts)
// ---------------------------------------------------------------------------

// Define BEFORE any vi.mock() calls so the factory closures can close over it.

const store = new Map<string, string>();

const mockRedis = {
  isOpen: true,
  get: vi.fn(async (key: string): Promise<string | null> => store.get(key) ?? null),
  set: vi.fn(async (key: string, value: string): Promise<string> => {
    store.set(key, value);
    return "OK";
  }),
  incr: vi.fn(async (key: string): Promise<number> => {
    const current = Number(store.get(key) ?? "0");
    const next = current + 1;
    store.set(key, String(next));
    return next;
  }),
  expire: vi.fn(async (): Promise<number> => 1),
};

// ---------------------------------------------------------------------------
// Module mocks — must be declared before the first import of any module that
// transitively uses them.  vi.mock() is hoisted to the top of the file.
// vi.hoisted() is used to share constants between the hoisted mock factories
// and the rest of the test module.
// ---------------------------------------------------------------------------

// Tiny limits so tests finish quickly.
const { LIMITS } = vi.hoisted(() => ({
  LIMITS: {
    TEST_ANON_READ_LIMIT: 3,
    TEST_ANON_WRITE_LIMIT: 2,
    TEST_APIKEY_READ_LIMIT: 5,
    TEST_APIKEY_WRITE_LIMIT: 4,
    TEST_ABUSE_THRESHOLD: 9999, // effectively disabled in these tests
  },
}));

const TEST_ANON_READ_LIMIT = LIMITS.TEST_ANON_READ_LIMIT;
const TEST_ANON_WRITE_LIMIT = LIMITS.TEST_ANON_WRITE_LIMIT;
const TEST_APIKEY_READ_LIMIT = LIMITS.TEST_APIKEY_READ_LIMIT;
const TEST_APIKEY_WRITE_LIMIT = LIMITS.TEST_APIKEY_WRITE_LIMIT;

vi.mock("../src/config", () => ({
  getConfig: () => ({
    anonReadLimit: 3,
    anonWriteLimit: 2,
    apiKeyReadLimit: 5,
    apiKeyWriteLimit: 4,
    abuseBurstThreshold: 9999,
    logLevel: "error",
    // Other fields that may be accessed during module init
    proposalListTtl: 30,
    proposalItemTtl: 10,
    leaderboardCacheTtl: 60,
  }),
  resetConfigForTesting: () => {},
}));

vi.mock("../src/middleware/redisCache", () => ({
  getRedis: () => mockRedis,
  isRedisReady: () => true,
}));

vi.mock("../src/middleware/requestTracing", () => ({
  log: () => {},
}));

vi.mock("../src/services/apiKeyService", () => ({
  suspendApiKey: vi.fn(async () => {}),
}));

// ---------------------------------------------------------------------------
// Import the middleware AFTER all mocks are registered
// ---------------------------------------------------------------------------

import express, { Request, Response } from "express";
import request from "supertest";
import { rateLimit } from "../src/middleware/rateLimit";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Build a minimal Express app that runs rateLimit and then echoes 200.
 * The caller may attach custom properties to req before the middleware runs by
 * providing a setup middleware.
 */
function buildApp(setup?: (req: Request, res: Response, next: () => void) => void) {
  const app = express();
  if (setup) {
    app.use((req, res, next) => {
      setup(req, res, next);
    });
  }
  app.use(rateLimit);
  app.use((_req: Request, res: Response) => res.status(200).json({ ok: true }));
  return app;
}

/** Fire `count` identical GET requests against `app` at `path`. */
async function fireGets(app: ReturnType<typeof express>, count: number, path = "/") {
  const results = [];
  for (let i = 0; i < count; i++) {
    results.push(await request(app).get(path));
  }
  return results;
}

/** Fire `count` identical POST requests against `app` at `path`. */
async function firePosts(app: ReturnType<typeof express>, count: number, path = "/") {
  const results = [];
  for (let i = 0; i < count; i++) {
    results.push(await request(app).post(path));
  }
  return results;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("rate-limit tier behavior", () => {
  beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
    // Restore the counter behavior after clearAllMocks resets the spy
    mockRedis.incr.mockImplementation(async (key: string): Promise<number> => {
      const current = Number(store.get(key) ?? "0");
      const next = current + 1;
      store.set(key, String(next));
      return next;
    });
    mockRedis.get.mockImplementation(async (key: string): Promise<string | null> => {
      return store.get(key) ?? null;
    });
    mockRedis.set.mockImplementation(async (key: string, value: string): Promise<string> => {
      store.set(key, value);
      return "OK";
    });
    mockRedis.expire.mockImplementation(async (): Promise<number> => 1);
  });

  afterEach(() => {
    store.clear();
  });

  // ── anon tier — read ───────────────────────────────────────────────────

  describe("anon tier — read limit", () => {
    it(`allows exactly ${TEST_ANON_READ_LIMIT} GET requests`, async () => {
      const app = buildApp();
      const responses = await fireGets(app, TEST_ANON_READ_LIMIT);
      for (const res of responses) {
        expect(res.status).toBe(200);
      }
    });

    it("returns 429 on the request that exceeds the anon read limit", async () => {
      const app = buildApp();
      await fireGets(app, TEST_ANON_READ_LIMIT);
      const over = await request(app).get("/");
      expect(over.status).toBe(429);
    });

    it("includes Retry-After on the 429 response for anon read", async () => {
      const app = buildApp();
      await fireGets(app, TEST_ANON_READ_LIMIT);
      const over = await request(app).get("/");
      expect(over.headers["retry-after"]).toBe("60");
    });

    it("returns RATE_LIMITED error code in the 429 body for anon read", async () => {
      const app = buildApp();
      await fireGets(app, TEST_ANON_READ_LIMIT);
      const over = await request(app).get("/");
      expect(over.body.error.code).toBe("RATE_LIMITED");
    });
  });

  // ── anon tier — write ──────────────────────────────────────────────────

  describe("anon tier — write limit", () => {
    it(`allows exactly ${TEST_ANON_WRITE_LIMIT} POST requests`, async () => {
      const app = buildApp();
      const responses = await firePosts(app, TEST_ANON_WRITE_LIMIT);
      for (const res of responses) {
        expect(res.status).toBe(200);
      }
    });

    it("returns 429 on the request that exceeds the anon write limit", async () => {
      const app = buildApp();
      await firePosts(app, TEST_ANON_WRITE_LIMIT);
      const over = await request(app).post("/");
      expect(over.status).toBe(429);
    });

    it("includes Retry-After on the 429 response for anon write", async () => {
      const app = buildApp();
      await firePosts(app, TEST_ANON_WRITE_LIMIT);
      const over = await request(app).post("/");
      expect(over.headers["retry-after"]).toBe("60");
    });

    it("returns RATE_LIMITED error code in the 429 body for anon write", async () => {
      const app = buildApp();
      await firePosts(app, TEST_ANON_WRITE_LIMIT);
      const over = await request(app).post("/");
      expect(over.body.error.code).toBe("RATE_LIMITED");
    });
  });

  // ── api_key tier — read ────────────────────────────────────────────────

  describe("api_key tier — read limit", () => {
    const KEY_ID = "test-key-id-read";

    function withApiKeyTier(req: Request, _res: Response, next: () => void) {
      (req as Request & { apiKeyTier: string; apiKeyMeta: { id: string } }).apiKeyTier = "api_key";
      (req as Request & { apiKeyTier: string; apiKeyMeta: { id: string } }).apiKeyMeta = { id: KEY_ID };
      next();
    }

    it(`allows exactly ${TEST_APIKEY_READ_LIMIT} GET requests`, async () => {
      const app = buildApp(withApiKeyTier);
      const responses = await fireGets(app, TEST_APIKEY_READ_LIMIT);
      for (const res of responses) {
        expect(res.status).toBe(200);
      }
    });

    it("returns 429 on the request that exceeds the api_key read limit", async () => {
      const app = buildApp(withApiKeyTier);
      await fireGets(app, TEST_APIKEY_READ_LIMIT);
      const over = await request(app).get("/");
      expect(over.status).toBe(429);
    });

    it("includes Retry-After on the 429 response for api_key read", async () => {
      const app = buildApp(withApiKeyTier);
      await fireGets(app, TEST_APIKEY_READ_LIMIT);
      const over = await request(app).get("/");
      expect(over.headers["retry-after"]).toBe("60");
    });

    it("returns RATE_LIMITED error code in the 429 body for api_key read", async () => {
      const app = buildApp(withApiKeyTier);
      await fireGets(app, TEST_APIKEY_READ_LIMIT);
      const over = await request(app).get("/");
      expect(over.body.error.code).toBe("RATE_LIMITED");
    });
  });

  // ── api_key tier — write ───────────────────────────────────────────────

  describe("api_key tier — write limit", () => {
    const KEY_ID = "test-key-id-write";

    function withApiKeyTier(req: Request, _res: Response, next: () => void) {
      (req as Request & { apiKeyTier: string; apiKeyMeta: { id: string } }).apiKeyTier = "api_key";
      (req as Request & { apiKeyTier: string; apiKeyMeta: { id: string } }).apiKeyMeta = { id: KEY_ID };
      next();
    }

    it(`allows exactly ${TEST_APIKEY_WRITE_LIMIT} POST requests`, async () => {
      const app = buildApp(withApiKeyTier);
      const responses = await firePosts(app, TEST_APIKEY_WRITE_LIMIT);
      for (const res of responses) {
        expect(res.status).toBe(200);
      }
    });

    it("returns 429 on the request that exceeds the api_key write limit", async () => {
      const app = buildApp(withApiKeyTier);
      await firePosts(app, TEST_APIKEY_WRITE_LIMIT);
      const over = await request(app).post("/");
      expect(over.status).toBe(429);
    });

    it("includes Retry-After on the 429 response for api_key write", async () => {
      const app = buildApp(withApiKeyTier);
      await firePosts(app, TEST_APIKEY_WRITE_LIMIT);
      const over = await request(app).post("/");
      expect(over.headers["retry-after"]).toBe("60");
    });

    it("returns RATE_LIMITED error code in the 429 body for api_key write", async () => {
      const app = buildApp(withApiKeyTier);
      await firePosts(app, TEST_APIKEY_WRITE_LIMIT);
      const over = await request(app).post("/");
      expect(over.body.error.code).toBe("RATE_LIMITED");
    });
  });

  // ── Tier upgrade: anon → api_key ───────────────────────────────────────

  describe("tier upgrade from anon to api_key", () => {
    it("resets the write counter when upgrading from anon to api_key", async () => {
      const KEY_ID = "upgrade-key-id";

      // Phase 1: exhaust the anon write limit and confirm the 11th is blocked.
      // We use separate apps below so the same supertest agent doesn't share
      // persistent connections that might blur the tier boundary.  The shared
      // in-memory store is what matters: both apps hit the same mockRedis.

      const anonApp = buildApp(); // no apiKeyTier → "anon"
      await firePosts(anonApp, TEST_ANON_WRITE_LIMIT);
      const blockedAnon = await request(anonApp).post("/");
      expect(blockedAnon.status).toBe(429);

      // Phase 2: same store, but now requests carry an api_key tier with a
      // distinct key ID.  The Redis key scope is "key:<KEY_ID>:write" rather
      // than "ip:<ip>:write", so the counter starts fresh at 0.
      const apiKeyApp = buildApp((req, _res, next) => {
        (req as Request & { apiKeyTier: string; apiKeyMeta: { id: string } }).apiKeyTier = "api_key";
        (req as Request & { apiKeyTier: string; apiKeyMeta: { id: string } }).apiKeyMeta = { id: KEY_ID };
        next();
      });

      const apiKeyResponses = await firePosts(apiKeyApp, TEST_APIKEY_WRITE_LIMIT);
      for (const res of apiKeyResponses) {
        expect(res.status).toBe(200);
      }

      // The api_key limit is not exhausted yet when anon was already blocked,
      // confirming the two tiers use independent counters.
    });

    it("anon counter does not bleed into api_key counter", async () => {
      const KEY_ID = "bleed-check-key-id";

      // Fire exactly (anon_read_limit) anonymous GETs to max out the anon bucket.
      const anonApp = buildApp();
      await fireGets(anonApp, TEST_ANON_READ_LIMIT);
      const anonBlocked = await request(anonApp).get("/");
      expect(anonBlocked.status).toBe(429);

      // Switch to api_key tier — should be able to send all api_key reads.
      const apiKeyApp = buildApp((req, _res, next) => {
        (req as Request & { apiKeyTier: string; apiKeyMeta: { id: string } }).apiKeyTier = "api_key";
        (req as Request & { apiKeyTier: string; apiKeyMeta: { id: string } }).apiKeyMeta = { id: KEY_ID };
        next();
      });

      const apiKeyResponses = await fireGets(apiKeyApp, TEST_APIKEY_READ_LIMIT);
      for (const res of apiKeyResponses) {
        expect(res.status).toBe(200);
      }
    });

    it("two different api_key IDs have independent write counters", async () => {
      const KEY_A = "key-a";
      const KEY_B = "key-b";

      function appForKey(id: string) {
        return buildApp((req, _res, next) => {
          (req as Request & { apiKeyTier: string; apiKeyMeta: { id: string } }).apiKeyTier = "api_key";
          (req as Request & { apiKeyTier: string; apiKeyMeta: { id: string } }).apiKeyMeta = { id };
          next();
        });
      }

      // Exhaust KEY_A's write limit.
      const appA = appForKey(KEY_A);
      await firePosts(appA, TEST_APIKEY_WRITE_LIMIT);
      const blockedA = await request(appA).post("/");
      expect(blockedA.status).toBe(429);

      // KEY_B's counter is untouched and can still accept all writes.
      const appB = appForKey(KEY_B);
      const bResponses = await firePosts(appB, TEST_APIKEY_WRITE_LIMIT);
      for (const res of bResponses) {
        expect(res.status).toBe(200);
      }
    });
  });

  // ── X-RateLimit-* response headers ────────────────────────────────────

  describe("X-RateLimit-* response headers", () => {
    it("sets X-RateLimit-Tier to 'anon' for unauthenticated requests", async () => {
      const app = buildApp();
      const res = await request(app).get("/");
      expect(res.headers["x-ratelimit-tier"]).toBe("anon");
    });

    it("sets X-RateLimit-Limit to the anon read limit", async () => {
      const app = buildApp();
      const res = await request(app).get("/");
      expect(Number(res.headers["x-ratelimit-limit"])).toBe(TEST_ANON_READ_LIMIT);
    });

    it("sets X-RateLimit-Remaining to the remaining requests after each call", async () => {
      const app = buildApp();
      const first = await request(app).get("/");
      expect(Number(first.headers["x-ratelimit-remaining"])).toBe(TEST_ANON_READ_LIMIT - 1);

      const second = await request(app).get("/");
      expect(Number(second.headers["x-ratelimit-remaining"])).toBe(TEST_ANON_READ_LIMIT - 2);
    });

    it("sets X-RateLimit-Tier to 'api_key' for authenticated requests", async () => {
      const KEY_ID = "header-check-key";
      const app = buildApp((req, _res, next) => {
        (req as Request & { apiKeyTier: string; apiKeyMeta: { id: string } }).apiKeyTier = "api_key";
        (req as Request & { apiKeyTier: string; apiKeyMeta: { id: string } }).apiKeyMeta = { id: KEY_ID };
        next();
      });
      const res = await request(app).get("/");
      expect(res.headers["x-ratelimit-tier"]).toBe("api_key");
    });

    it("sets X-RateLimit-Limit to the api_key read limit for authenticated requests", async () => {
      const KEY_ID = "header-limit-key";
      const app = buildApp((req, _res, next) => {
        (req as Request & { apiKeyTier: string; apiKeyMeta: { id: string } }).apiKeyTier = "api_key";
        (req as Request & { apiKeyTier: string; apiKeyMeta: { id: string } }).apiKeyMeta = { id: KEY_ID };
        next();
      });
      const res = await request(app).get("/");
      expect(Number(res.headers["x-ratelimit-limit"])).toBe(TEST_APIKEY_READ_LIMIT);
    });

    it("sets X-RateLimit-Remaining to 0 (not negative) once exhausted", async () => {
      const app = buildApp();
      await fireGets(app, TEST_ANON_READ_LIMIT + 1);
      const extra = await request(app).get("/");
      expect(Number(extra.headers["x-ratelimit-remaining"])).toBe(0);
    });
  });

  // ── Redis unavailable — degrade gracefully ─────────────────────────────

  describe("Redis unavailable — graceful degradation", () => {
    it("passes all requests through when Redis reports isOpen = false", async () => {
      const closedRedis = { ...mockRedis, isOpen: false };
      vi.mocked(vi.importMock("../src/middleware/redisCache")).getRedis = () => closedRedis;

      // We can't re-mock an already-loaded module mid-test, so instead
      // simulate the degraded-graceful path by toggling the isOpen flag on the
      // shared mockRedis object (the middleware checks redis?.isOpen).
      const originalIsOpen = mockRedis.isOpen;
      (mockRedis as { isOpen: boolean }).isOpen = false;

      const app = buildApp();
      // Fire well over the anon read limit — all should pass because Redis is "down".
      const responses = await fireGets(app, TEST_ANON_READ_LIMIT + 5);
      for (const res of responses) {
        expect(res.status).toBe(200);
      }

      (mockRedis as { isOpen: boolean }).isOpen = originalIsOpen;
    });

    it("sets X-RateLimit-Remaining to the configured maximum when Redis is down", async () => {
      (mockRedis as { isOpen: boolean }).isOpen = false;

      const app = buildApp();
      const res = await request(app).get("/");
      expect(Number(res.headers["x-ratelimit-remaining"])).toBe(TEST_ANON_READ_LIMIT);

      (mockRedis as { isOpen: boolean }).isOpen = true;
    });
  });
});
