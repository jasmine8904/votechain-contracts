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

import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import app from "../src/app";

const INDEXER_URL = process.env.INDEXER_URL ?? "http://localhost:3001";
const CACHE_INVALIDATION_TIMEOUT_MS = 10_000;
const CACHE_INVALIDATION_POLL_MS = 200;

async function isServiceReachable(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
    return response.status < 500;
  } catch {
    return false;
  }
}

async function waitForCacheInvalidation(
  proposalId: string,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await request(app).get("/api/proposals");
    const proposals: Array<{ id?: string }> = Array.isArray(response.body)
      ? response.body
      : [];
    if (proposals.some((proposal) => proposal.id === proposalId)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, CACHE_INVALIDATION_POLL_MS));
  }
  return false;
}

describe("proposal HTTP lifecycle", () => {
=======
  beforeEach(() => {
    // The current backend has no persistent proposal store. These hooks are the
    // boundary where the test database fixture from dependency #26 belongs.
  });

  afterEach(() => {
    // Tear down the seeded database fixture here once dependency #26 lands.
  });

  it("lists proposals", async () => {
    const response = await request(app).get("/api/proposals");

    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
  });

  it("gets a proposal by ID", async () => {
    const response = await request(app).get("/api/proposals/proposal-1");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ id: "proposal-1" });
  });

  it("returns 304 when If-None-Match matches the proposal ETag", async () => {
    const first = await request(app).get("/api/proposals");

    expect(first.status).toBe(200);
    const etag = first.headers.etag;
    expect(etag).toBeTruthy();

    const second = await request(app)
      .get("/api/proposals")
      .set("If-None-Match", etag);

    expect(second.status).toBe(304);
    expect(second.text).toBe("");
    expect(second.body).toEqual({});
  });

  it("returns 200 with a body when If-None-Match does not match", async () => {
    const response = await request(app)
      .get("/api/proposals")
      .set("If-None-Match", '"stale-etag"');

    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
  });

  it("invalidates proposal cache through HTTP", async () => {
    const response = await request(app)
      .post("/api/proposals/invalidate")
      .send({ id: "proposal-1" });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, invalidated: "proposal-1" });
  });

  it("invalidates the backend proposal cache after the indexer ingests an event", async (ctx) => {
    const indexerAvailable = await isServiceReachable(`${INDEXER_URL}/health`);
    if (!indexerAvailable) {
      ctx.skip();
      return;
    }

    // Prime the backend cache: first read is a miss, second read is a hit.
    const primeMiss = await request(app).get("/api/proposals");
    expect(primeMiss.status).toBe(200);
    expect(primeMiss.headers["x-cache"]).toBe("MISS");

    const primeHit = await request(app).get("/api/proposals");
    expect(primeHit.status).toBe(200);
    expect(primeHit.headers["x-cache"]).toBe("HIT");

    // Ingest a new proposal event through the indexer service.
    const proposalId = `proposal-integration-${Date.now()}`;
    const ingest = await fetch(`${INDEXER_URL}/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "ProposalCreated",
        proposalId,
        title: "Integration test proposal",
      }),
    });
    expect(ingest.ok).toBe(true);

    // Wait for the indexer to invalidate the backend cache.
    const invalidated = await waitForCacheInvalidation(
      proposalId,
      CACHE_INVALIDATION_TIMEOUT_MS,
    );
    expect(invalidated).toBe(true);

    // The subsequent read must return fresh data and bypass the stale cache.
    const fresh = await request(app).get("/api/proposals");
    expect(fresh.status).toBe(200);
    expect(fresh.headers["x-cache"]).toBe("MISS");
    expect(fresh.body).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: proposalId })]),
    );
  });

  it.todo("creates a proposal after the backend proposal store is implemented");
  it.todo("casts a vote after the backend voting endpoint is implemented");
});