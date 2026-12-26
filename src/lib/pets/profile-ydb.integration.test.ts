import { createRequire } from "node:module";

import { expect, it, vi } from "vitest";
import type { Session } from "ydb-sdk";

import { CATALOG_PAGE_SIZE } from "@/lib/pets/pagination";
import { getApprovedPetPageForOwner } from "@/lib/pets/repository";
import { destroyYdbDriver, TypedValues, withSession } from "@/lib/ydb/client";
import { rowsFromResult, textAt } from "@/lib/ydb/result";
import { TABLES } from "@/lib/ydb/schema";

// Read-only. The local fixture needs an owner with more than 200 approved cards.
it.skipIf(process.env.PET_PROFILE_YDB_INTEGRATION !== "1")(
  "matches every page against a primary scan and reads only one boundary row and the requested cards",
  async () => {
    const endpoint = process.env.YDB_PETS_ENDPOINT;
    if (!endpoint || !/^grpc:\/\/127\.0\.0\.1:\d+$/.test(endpoint) ||
        process.env.YDB_ENDPOINT !== endpoint || process.env.YDB_PETS_DATABASE !== "/local" ||
        process.env.CODEX_PETS_DATA_SOURCE === "mock") {
      throw new Error("A local YDB fixture with matching loopback endpoints is required");
    }
    try {
      const { ownerId, slugs } = await withSession(async session => {
        const owners = await session.executeQuery(`
SELECT owner_id, COUNT(*) AS n FROM ${TABLES.pets}
WHERE status = "approved" GROUP BY owner_id ORDER BY n DESC LIMIT 1;`);
        const ownerId = textAt(rowsFromResult(owners)[0], 0);
        const slugs: string[] = [];
        await session.streamExecuteScanQuery(`
DECLARE $owner_id AS Utf8;
DECLARE $status AS Utf8;
SELECT slug FROM ${TABLES.pets} VIEW PRIMARY KEY
WHERE owner_id = $owner_id AND status = $status
ORDER BY approved_at DESC, created_at DESC, slug DESC;`, part => {
          if (part.resultSet?.truncated) throw new Error("Truncated profile reference");
          if (part.resultSet) {
            for (const row of rowsFromResult({ resultSets: [part.resultSet] })) slugs.push(textAt(row, 0));
          }
        }, { $owner_id: TypedValues.utf8(ownerId), $status: TypedValues.utf8("approved") });
        expect(slugs.length).toBeGreaterThan(200);
        return { ownerId, slugs };
      });

      // Instrument the same CommonJS SDK instance as the application.
      const sdk = createRequire(import.meta.url)("ydb-sdk") as typeof import("ydb-sdk");
      const original = sdk.TableSession.prototype.executeQuery;
      const reads = new Map<string, number>();
      vi.spyOn(sdk.TableSession.prototype, "executeQuery").mockImplementation(
        async function (this: Session, query, params, tx, settings) {
          const stats = (settings ?? new sdk.ExecuteQuerySettings())
            .withCollectStats(sdk.Ydb.Table.QueryStatsCollection.Mode.STATS_COLLECTION_BASIC);
          const result = await original.call(this, query, params, tx, stats);
          for (const phase of result.queryStats?.queryPhases ?? []) {
            for (const access of phase.tableAccess ?? []) {
              const name = access.name ?? "";
              reads.set(name, (reads.get(name) ?? 0) + Number(access.reads?.rows ?? 0));
            }
          }
          return result;
        },
      );
      const profile = { userId: ownerId, displayName: "Test", profileSlug: "test", avatarUrl: null };
      const last = Math.ceil(slugs.length / CATALOG_PAGE_SIZE);
      for (let page = last + 1; page >= 1; page -= 1) {
        reads.clear();
        const { pets, total } = await getApprovedPetPageForOwner(profile, page);
        const expected = slugs.slice((page - 1) * CATALOG_PAGE_SIZE, page * CATALOG_PAGE_SIZE);
        expect(total).toBe(slugs.length);
        expect(pets.map(pet => pet.slug)).toEqual(expected);
        expect(reads.get(`/local/${TABLES.profilePagination}`)).toBe(1);
        expect(reads.has(`/local/${TABLES.pets}`)).toBe(false);
        expect(reads.get(`/local/${TABLES.pets}/by_owner_approved/indexImplTable`) ?? 0).toBe(expected.length);
        expect(reads.get(`/local/${TABLES.metrics}`) ?? 0).toBeLessThanOrEqual(expected.length);
      }
    } finally {
      vi.restoreAllMocks();
      await destroyYdbDriver();
    }
  },
  60_000,
);
