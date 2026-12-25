import { expect, it } from "vitest";
import { ReadTableSettings } from "ydb-sdk";

import { countApprovedPets, listApprovedPetsForSearch } from "@/lib/pets/repository";
import { destroyYdbDriver, withSession } from "@/lib/ydb/client";
import { rowsFromResult, textAt, uintAt } from "@/lib/ydb/result";
import { TABLES } from "@/lib/ydb/schema";

// Read-only. Use an idle local fixture with >1,000 approved pets with metrics.
it.skipIf(process.env.PET_CATALOG_YDB_INTEGRATION !== "1")(
  "matches the complete approved catalog against a direct read of the metrics table",
  async () => {
    const endpoint = process.env.YDB_PETS_ENDPOINT;
    if (
      !endpoint || !/^grpc:\/\/127\.0\.0\.1:\d+$/.test(endpoint) ||
      process.env.YDB_ENDPOINT !== endpoint || process.env.YDB_PETS_DATABASE !== "/local" ||
      process.env.CODEX_PETS_DATA_SOURCE === "mock"
    ) {
      throw new Error("A local YDB fixture with matching loopback endpoints is required");
    }

    try {
      const expected = await withSession(async session => {
        const metrics = new Map<string, number[]>();
        const columns = new ReadTableSettings().withColumns(
          "pet_slug", "download_count", "install_count", "like_count",
        );
        await session.streamReadTable(TABLES.metrics, part => {
          for (const row of rowsFromResult({ resultSets: [part.resultSet] })) {
            metrics.set(textAt(row, 0), [uintAt(row, 1), uintAt(row, 2), uintAt(row, 3)]);
          }
        }, columns);
        // ReadTable marks individual chunks as truncated even for a complete stream.
        const count = await session.executeQuery(`SELECT COUNT(*) FROM ${TABLES.metrics};`);
        expect(metrics.size).toBe(uintAt(rowsFromResult(count)[0], 0));
        return metrics;
      });

      const pets = await listApprovedPetsForSearch();
      expect(pets).toHaveLength(await countApprovedPets());
      expect(new Set(pets.map(pet => pet.slug)).size).toBe(pets.length);
      expect(pets.filter(pet => expected.has(pet.slug)).length).toBeGreaterThan(1000);
      for (const pet of pets) {
        expect([pet.downloadCount, pet.installCount, pet.likeCount], pet.slug)
          .toEqual(expected.get(pet.slug) ?? [0, 0, 0]);
      }
    } finally {
      await destroyYdbDriver();
    }
  },
  60_000,
);
