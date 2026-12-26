import { expect, it } from "vitest";
import { Ydb } from "ydb-sdk";

import { CATALOG_PAGE_SIZE } from "@/lib/pets/pagination";
import { approvedProfilePageQuery, getApprovedPetPageForOwner } from "@/lib/pets/repository";
import { destroyYdbDriver, ExecuteQuerySettings, TypedValues, withSession } from "@/lib/ydb/client";
import { rowsFromResult, textAt } from "@/lib/ydb/result";
import { TABLES } from "@/lib/ydb/schema";

// Read-only. The local fixture needs an owner with more than 200 approved cards.
it.skipIf(process.env.PET_PROFILE_YDB_INTEGRATION !== "1")(
  "counts every approved pet and reads a single ordered page from the covering index",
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
        const params = {
          $owner_id: TypedValues.utf8(ownerId),
          $status: TypedValues.utf8("approved"),
        };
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
        }, params);
        expect(slugs.length).toBeGreaterThan(200);
        const result = await session.executeQuery(
          approvedProfilePageQuery(),
          { ...params, $offset: TypedValues.uint64(0) },
          undefined,
          new ExecuteQuerySettings().withCollectStats(Ydb.Table.QueryStatsCollection.Mode.STATS_COLLECTION_BASIC),
        );
        const reads = result.queryStats?.queryPhases?.flatMap(phase => phase.tableAccess ?? []) ?? [];
        expect(reads.length).toBeGreaterThan(0);
        for (const read of reads) {
          expect(read.name).toMatch(/\/codex_pets\/by_owner_approved\/indexImplTable$/);
        }
        expect(reads.reduce((sum, read) => sum + Number(read.reads?.rows ?? 0), 0))
          .toBe(slugs.length + CATALOG_PAGE_SIZE);
        return { ownerId, slugs };
      });

      const profile = { userId: ownerId, displayName: "Test", profileSlug: "test", avatarUrl: null };
      const last = Math.ceil(slugs.length / CATALOG_PAGE_SIZE);
      for (const page of [1, 2, last, last + 1]) {
        const { pets, total } = await getApprovedPetPageForOwner(profile, page);
        expect(total).toBe(slugs.length);
        expect(pets.map(pet => pet.slug)).toEqual(slugs.slice((page - 1) * CATALOG_PAGE_SIZE, page * CATALOG_PAGE_SIZE));
      }
    } finally {
      await destroyYdbDriver();
    }
  },
  60_000,
);
