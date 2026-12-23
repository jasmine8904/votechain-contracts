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

import { Router, Request, Response } from "express";
import { getGovernanceAnalytics } from "../services/analyticsService";
import { getAnalyticsDb, readBuckets } from "../services/analyticsBucketService";
import { getRedis } from "../middleware/redisCache";
import { aggregateIntoBuckets, BucketGranularity } from "../services/analyticsAggregation";

const router = Router();

const ALLOWED_RANGES = ["7d", "30d", "90d", "all"] as const;
type AnalyticsRange = (typeof ALLOWED_RANGES)[number];

/**
 * GET /governance/analytics?range=7d|30d|90d|all
 *
 * Returns the governance health metrics backing GovernanceDashboard.tsx
 * (issue #104): participation rate per proposal, pass rate, average
 * quorum fill rate, and voter retention. The optional `range` query
 * parameter selects the window used for participation-over-time and
 * pass-rate calculations; it defaults to 30 days when omitted. Cached in
 * Redis for 60 seconds so the dashboard's 60-second polling interval does
 * not recompute on every request.
 */
router.get("/governance/analytics", async (req: Request, res: Response) => {
  const rawRange = req.query.range;
  let range: AnalyticsRange = "30d";
  if (rawRange !== undefined) {
    if (typeof rawRange !== "string" || !ALLOWED_RANGES.includes(rawRange as AnalyticsRange)) {
      return res.status(400).json({
        error: `range must be one of: ${ALLOWED_RANGES.join(", ")}`,
      });
    }
    range = rawRange as AnalyticsRange;
  }
  try {
    const analytics = await getGovernanceAnalytics(getRedis(), range);
    return res.json(analytics);
  } catch (error) {
    console.error("[Analytics] Error computing governance analytics:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * GET /analytics?granularity=hour|day&limit=N
 *
 * Precomputed, UTC-aligned proposal and vote counts (#524).
 */
router.get("/analytics", async (req: Request, res: Response) => {
  const granularity = req.query.granularity ?? "day";
  if (granularity !== "hour" && granularity !== "day") {
    return res.status(400).json({ error: "granularity must be 'hour' or 'day'" });
  }
  const limit = Number(req.query.limit ?? 30);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    return res.status(400).json({ error: "limit must be an integer from 1 to 1000" });
  }
  const db = getAnalyticsDb();
  if (!db) return res.status(503).json({ error: "Analytics database not configured" });
  try {
    return res.json({ granularity, buckets: await readBuckets(db, granularity, limit) });
  } catch (error) {
    console.error("[Analytics] Error reading buckets:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
