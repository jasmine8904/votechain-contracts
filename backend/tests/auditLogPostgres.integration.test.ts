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

/** @vitest-environment node */

/**
 * Backend → PostgreSQL integration test (issue #620).
 *
 * Spins up a real PostgreSQL container via testcontainers, creates the
 * admin_audit_log schema (matching indexer migration 004), exercises write
 * and read operations inline, then tears down the container.
 *
 * Run with:
 *   cd backend && npx vitest run tests/auditLogPostgres.integration.test.ts
 *
 * Skipped in normal CI (requires Docker) — run explicitly or in a
 * Docker-enabled environment.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GenericContainer, StartedTestContainer, Wait } from "testcontainers";
import { Client } from "pg";

// ---------------------------------------------------------------------------
// Types mirroring the production AuditLogEntry shape
// ---------------------------------------------------------------------------

type AdminOperation =
  | "cancel"
  | "execute"
  | "update_quorum"
  | "transfer_admin"
  | "pause"
  | "unpause";

interface AuditLogRow {
  /**
   * pg returns BIGSERIAL/BIGINT columns as strings to avoid JavaScript's
   * 53-bit integer precision limit.  The helpers below parse this to a
   * number where needed.
   */
  id: string;
  timestamp: Date;
  admin_address: string;
  operation: AdminOperation;
  /** pg returns BIGINT as a string; null stays null. */
  proposal_id: string | null;
  tx_hash: string;
}

interface InsertInput {
  admin_address: string;
  operation: AdminOperation;
  proposal_id: number | null;
  tx_hash: string;
}

// ---------------------------------------------------------------------------
// PG-backed helpers (inline — no production code modified)
// ---------------------------------------------------------------------------

/**
 * Inserts one audit log entry and returns the stored row (with id and
 * server-assigned timestamp).
 */
async function pgInsert(
  client: Client,
  input: InsertInput,
): Promise<AuditLogRow> {
  const result = await client.query<AuditLogRow>(
    `INSERT INTO admin_audit_log (admin_address, operation, proposal_id, tx_hash)
     VALUES ($1, $2, $3, $4)
     RETURNING id, timestamp, admin_address, operation, proposal_id, tx_hash`,
    [input.admin_address, input.operation, input.proposal_id, input.tx_hash],
  );
  return result.rows[0];
}

/**
 * Queries the audit log newest-first with an optional operation filter.
 */
async function pgQuery(
  client: Client,
  opts: { operation?: AdminOperation; limit?: number } = {},
): Promise<AuditLogRow[]> {
  const params: (string | number)[] = [];
  const conditions: string[] = [];

  if (opts.operation !== undefined) {
    params.push(opts.operation);
    conditions.push(`operation = $${params.length}`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const limitClause = opts.limit !== undefined ? `LIMIT ${opts.limit}` : "";

  const result = await client.query<AuditLogRow>(
    `SELECT id, timestamp, admin_address, operation, proposal_id, tx_hash
     FROM admin_audit_log
     ${where}
     ORDER BY id DESC
     ${limitClause}`,
    params,
  );

  return result.rows;
}

// ---------------------------------------------------------------------------
// Container and client lifecycle
// ---------------------------------------------------------------------------

let container: StartedTestContainer;
let client: Client;

const PG_USER = "votechain";
const PG_PASSWORD = "votechain_test";
const PG_DB = "votechain_test";

/** DDL matching indexer migration 004_admin_audit_log.sql */
const CREATE_TABLE_DDL = `
  CREATE TABLE IF NOT EXISTS admin_audit_log (
    id            BIGSERIAL   PRIMARY KEY,
    timestamp     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    admin_address TEXT        NOT NULL,
    operation     TEXT        NOT NULL,
    proposal_id   BIGINT,
    tx_hash       TEXT        NOT NULL,
    CONSTRAINT chk_admin_audit_log_operation
      CHECK (operation IN (
        'cancel', 'execute', 'update_quorum',
        'transfer_admin', 'pause', 'unpause'
      ))
  );

  CREATE INDEX IF NOT EXISTS idx_admin_audit_log_admin
    ON admin_audit_log (admin_address);

  CREATE INDEX IF NOT EXISTS idx_admin_audit_log_operation
    ON admin_audit_log (operation);

  CREATE INDEX IF NOT EXISTS idx_admin_audit_log_id_desc
    ON admin_audit_log (id DESC);
`;

beforeAll(async () => {
  container = await new GenericContainer("postgres:16-alpine")
    .withEnvironment({
      POSTGRES_USER: PG_USER,
      POSTGRES_PASSWORD: PG_PASSWORD,
      POSTGRES_DB: PG_DB,
    })
    .withExposedPorts(5432)
    .withWaitStrategy(
      Wait.forLogMessage(
        /database system is ready to accept connections/,
        // Postgres logs this twice on first boot; wait for the second occurrence.
        2,
      ),
    )
    .start();

  const host = container.getHost();
  const port = container.getMappedPort(5432);

  client = new Client({
    host,
    port,
    user: PG_USER,
    password: PG_PASSWORD,
    database: PG_DB,
  });

  await client.connect();
  await client.query(CREATE_TABLE_DDL);
}, 60_000);

afterAll(async () => {
  await client.end();
  await container.stop();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("admin_audit_log — PostgreSQL-backed writes and reads", () => {
  it("inserts a single entry and reads it back with all fields matching", async () => {
    const input: InsertInput = {
      admin_address: "GADMIN1111111111111111111111111111111111111111111111111",
      operation: "execute",
      proposal_id: 42,
      tx_hash: "abc123def456",
    };

    const inserted = await pgInsert(client, input);

    // pg returns BIGSERIAL as a string; parse for numeric assertions.
    const insertedId = parseInt(inserted.id, 10);
    expect(Number.isInteger(insertedId)).toBe(true);
    expect(insertedId).toBeGreaterThan(0);
    expect(inserted.admin_address).toBe(input.admin_address);
    expect(inserted.operation).toBe(input.operation);
    // pg returns BIGINT as a string; compare numerically.
    expect(inserted.proposal_id).not.toBeNull();
    expect(parseInt(inserted.proposal_id!, 10)).toBe(input.proposal_id);
    expect(inserted.tx_hash).toBe(input.tx_hash);
    expect(inserted.timestamp).toBeInstanceOf(Date);

    // Read the row back directly by id.
    const result = await client.query<AuditLogRow>(
      "SELECT id, timestamp, admin_address, operation, proposal_id, tx_hash FROM admin_audit_log WHERE id = $1",
      [inserted.id],
    );

    expect(result.rows).toHaveLength(1);
    const row = result.rows[0];
    expect(row.id).toBe(inserted.id);
    expect(row.admin_address).toBe(input.admin_address);
    expect(row.operation).toBe(input.operation);
    expect(row.proposal_id).not.toBeNull();
    expect(parseInt(row.proposal_id!, 10)).toBe(input.proposal_id);
    expect(row.tx_hash).toBe(input.tx_hash);
    expect(row.timestamp).toBeInstanceOf(Date);
  });

  it("inserts multiple entries and returns them newest-first", async () => {
    // Clear table so the ordering assertion is deterministic.
    await client.query("DELETE FROM admin_audit_log");

    const inputs: InsertInput[] = [
      { admin_address: "GADMIN_A", operation: "cancel", proposal_id: 1, tx_hash: "tx-1" },
      { admin_address: "GADMIN_A", operation: "execute", proposal_id: 2, tx_hash: "tx-2" },
      { admin_address: "GADMIN_A", operation: "pause", proposal_id: null, tx_hash: "tx-3" },
    ];

    // Insert sequentially so IDs are assigned in order.
    const insertedIds: string[] = [];
    for (const inp of inputs) {
      const row = await pgInsert(client, inp);
      insertedIds.push(row.id);
    }

    const rows = await pgQuery(client);

    // Three rows returned, newest (highest id) first.
    // pg returns BIGSERIAL as strings; compare numerically.
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(parseInt(rows[0].id, 10)).toBeGreaterThan(parseInt(rows[1].id, 10));
    expect(parseInt(rows[1].id, 10)).toBeGreaterThan(parseInt(rows[2].id, 10));

    // The most-recently inserted row is first.
    expect(rows[0].id).toBe(insertedIds[2]);
    expect(rows[0].tx_hash).toBe("tx-3");
  });

  it("stores null proposal_id correctly for pause and transfer_admin operations", async () => {
    const pause = await pgInsert(client, {
      admin_address: "GADMIN_B",
      operation: "pause",
      proposal_id: null,
      tx_hash: "tx-pause",
    });

    const transfer = await pgInsert(client, {
      admin_address: "GADMIN_B",
      operation: "transfer_admin",
      proposal_id: null,
      tx_hash: "tx-xfer",
    });

    expect(pause.proposal_id).toBeNull();
    expect(transfer.proposal_id).toBeNull();
  });

  it("filters rows by operation column", async () => {
    await client.query("DELETE FROM admin_audit_log");

    await pgInsert(client, { admin_address: "GADMIN_C", operation: "execute", proposal_id: 10, tx_hash: "tx-exec-1" });
    await pgInsert(client, { admin_address: "GADMIN_C", operation: "cancel", proposal_id: 11, tx_hash: "tx-cancel" });
    await pgInsert(client, { admin_address: "GADMIN_C", operation: "execute", proposal_id: 12, tx_hash: "tx-exec-2" });
    await pgInsert(client, { admin_address: "GADMIN_C", operation: "unpause", proposal_id: null, tx_hash: "tx-unpause" });

    const executeRows = await pgQuery(client, { operation: "execute" });

    expect(executeRows).toHaveLength(2);
    expect(executeRows.every((r) => r.operation === "execute")).toBe(true);
    // Newest first: tx-exec-2 before tx-exec-1.
    expect(executeRows[0].tx_hash).toBe("tx-exec-2");
    expect(executeRows[1].tx_hash).toBe("tx-exec-1");

    const cancelRows = await pgQuery(client, { operation: "cancel" });
    expect(cancelRows).toHaveLength(1);
    expect(cancelRows[0].tx_hash).toBe("tx-cancel");
  });

  it("enforces the operation CHECK constraint — rejects unknown operations", async () => {
    await expect(
      client.query(
        "INSERT INTO admin_audit_log (admin_address, operation, proposal_id, tx_hash) VALUES ($1, $2, $3, $4)",
        ["GADMIN_D", "invalid_op", null, "tx-bad"],
      ),
    ).rejects.toThrow();
  });

  it("timestamps are stored as UTC and are parseable as Date objects", async () => {
    const before = new Date();

    const row = await pgInsert(client, {
      admin_address: "GADMIN_E",
      operation: "update_quorum",
      proposal_id: 99,
      tx_hash: "tx-ts-check",
    });

    const after = new Date();

    expect(row.timestamp).toBeInstanceOf(Date);
    expect(row.timestamp.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
    expect(row.timestamp.getTime()).toBeLessThanOrEqual(after.getTime() + 1000);
  });
});
