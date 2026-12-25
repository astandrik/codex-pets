import { decode } from "@toon-format/toon";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Session, Ydb } from "ydb-sdk";

type SessionWork = (session: Pick<Session, "executeQuery" | "streamExecuteScanQuery">) => Promise<unknown>;

const mocks = vi.hoisted(() => ({
  executeQuery: vi.fn(),
  streamExecuteScanQuery: vi.fn<Session["streamExecuteScanQuery"]>(),
  withSession: vi.fn<(work: SessionWork) => Promise<unknown>>(),
  isYdbConfigured: vi.fn(() => true),
}));

vi.mock("@/lib/ydb/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/ydb/client")>(),
  isYdbConfigured: mocks.isYdbConfigured,
  withSession: mocks.withSession,
}));

import { GET as getManifest } from "@/app/api/manifest/route";
import { GET as getToonManifest } from "@/app/api/manifest.toon/route";
import { GET as getPets } from "@/app/api/pets/route";
import { GET as getToonPets } from "@/app/api/pets.toon/route";
import { GET as getTags } from "@/app/api/tags/route";
import { GET as getToonTags } from "@/app/api/tags.toon/route";
import { ExecuteQuerySettings, TypedValues, Types } from "@/lib/ydb/client";
import { listApprovedPets, listApprovedPetsForSearch } from "@/lib/pets/repository";
import { searchApprovedPets } from "@/lib/pets/search/search-runtime";

function catalogResult(slugs: string[]) {
  return {
    resultSets: [{
      rows: slugs.map((slug) => ({
        items: [
          slug, `pet_${slug}`, slug, "Description", "/sheet.webp", "/pet.json",
          "/pet.zip", "webp", "creature", "[]", "approved", "", "", "", "", "",
          "2026-11-07T00:00:00Z", "2026-11-07T00:00:00Z", "2026-11-07T00:00:00Z", "",
        ].map((textValue) => ({ textValue })),
      })),
    }],
  };
}

function metricsResult(entries: Array<[string, number, number, number]>) {
  return {
    resultSets: [{
      rows: entries.map(([slug, downloads, installs, likes]) => ({
        items: [
          { textValue: slug }, { uint32Value: downloads },
          { uint32Value: installs }, { uint32Value: likes },
        ],
      })),
    }],
  };
}

function streamCatalog(...chunks: string[][]) {
  mocks.streamExecuteScanQuery.mockImplementation(async (_sql, consume) => {
    for (const slugs of chunks) {
      consume(Ydb.Table.ExecuteScanQueryPartialResult.create({
        resultSet: catalogResult(slugs).resultSets[0],
      }));
    }
  });
}

function serveCatalog(slugs: string[], metrics: Array<[string, number, number, number]> = []) {
  streamCatalog(slugs);
  mocks.executeQuery.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM codex_pet_metrics")) return metricsResult(metrics);
    throw new Error(`Unexpected query: ${sql}`);
  });
}

function metricsCalls() {
  return mocks.executeQuery.mock.calls.filter(([sql]) => sql.includes("FROM codex_pet_metrics"));
}

describe("catalog metric queries", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("CODEX_PETS_DATA_SOURCE", "ydb");
    vi.stubEnv("PET_SEARCH_MODE", "lexical");
    vi.stubEnv("YANDEX_METRIKA_MP_TOKEN", "");
    mocks.isYdbConfigured.mockReturnValue(true);
    mocks.withSession.mockImplementation(work => work(mocks));
  });

  afterEach(() => vi.unstubAllEnvs());

  it("reuses the same cacheable SQL and one typed list for 1, 600 and 601 keys", async () => {
    const statements: string[] = [];
    for (const count of [1, 600, 601]) {
      mocks.executeQuery.mockClear();
      const slugs = Array.from({ length: count }, (_, i) => `pet-${i}`);
      serveCatalog(slugs);

      const pets = await listApprovedPetsForSearch();
      expect(pets.map((pet) => pet.slug)).toEqual(slugs);
      expect(metricsCalls()).toHaveLength(1);
      const [sql, params, txControl, settings] = metricsCalls()[0];
      statements.push(sql);
      expect(sql).toContain("DECLARE $slugs AS List<Utf8>;");
      expect(sql).toContain("WHERE pet_slug IN $slugs;");
      expect(params).toEqual({ $slugs: TypedValues.list(Types.UTF8, slugs) });
      expect(txControl).toBeUndefined();
      expect(settings).toBeInstanceOf(ExecuteQuerySettings);
      expect(settings.keepInCache).toBe(true);
    }
    expect(new Set(statements).size).toBe(1);
  });

  it("deduplicates keys before sending the list", async () => {
    serveCatalog(["first", "first", "second"]);
    await listApprovedPetsForSearch();
    expect(metricsCalls()).toHaveLength(1);
    expect(metricsCalls()[0][1]).toEqual({
      $slugs: TypedValues.list(Types.UTF8, ["first", "second"]),
    });
  });

  it.each([
    [999, 1],
    [1000, 1],
    [1001, 2],
    [1465, 2],
    [2001, 3],
  ])("returns all counters for %i pets across the Table Service result cap", async (count, batches) => {
    const slugs = Array.from({ length: count }, (_, i) => `pet-${i}`);
    const catalog = [slugs[0], ...slugs];
    streamCatalog(catalog);
    mocks.executeQuery.mockImplementation(async (_sql, params) => {
      const requested: string[] = params.$slugs.value.items.map((item: { textValue: string }) => item.textValue);
      const rows = metricsResult(requested.slice(0, 1000).reverse().map(slug => {
        const n = Number(slug.slice(4));
        return [slug, n + 1, n + 2, n + 3];
      }));
      return { resultSets: [{ ...rows.resultSets[0], truncated: requested.length > 1000 }] };
    });

    const pets = await listApprovedPetsForSearch();
    expect(pets.map(pet => pet.slug)).toEqual(catalog);
    expect(pets.at(-1)).toMatchObject({
      downloadCount: count, installCount: count + 1, likeCount: count + 2,
    });
    expect(pets[0]).toMatchObject({ downloadCount: 1, installCount: 2, likeCount: 3 });
    const calls = metricsCalls();
    expect(calls).toHaveLength(batches);
    expect(calls.flatMap(([, params]) => params.$slugs.value.items)).toEqual(
      slugs.map(textValue => ({ textValue })),
    );
    expect(new Set(calls.map(([sql]) => sql)).size).toBe(1);
    expect(calls.every(([, , , settings]) => settings.keepInCache)).toBe(true);
  });

  it.each([
    { resultSets: [] },
    { resultSets: [{ rows: [] }, { rows: [] }] },
    { resultSets: [{ rows: [], truncated: true }] },
  ])("rejects incomplete metrics instead of substituting zeroes", async result => {
    streamCatalog(["missing"]);
    mocks.executeQuery.mockResolvedValueOnce(result);
    await expect(listApprovedPetsForSearch()).rejects.toThrow(/incomplete/i);
  });

  it("discards earlier batches when a session retries after a second-batch failure", async () => {
    const slugs = Array.from({ length: 1001 }, (_, index) => `pet-${index}`);
    streamCatalog(slugs);
    mocks.executeQuery
      .mockResolvedValueOnce(metricsResult([["pet-0", 10, 0, 0]]))
      .mockRejectedValueOnce(new Error("session unavailable"))
      .mockResolvedValueOnce(metricsResult([]))
      .mockResolvedValueOnce(metricsResult([["pet-1000", 11, 12, 13]]));
    mocks.withSession.mockImplementation(async work => work(mocks).catch(() => work(mocks)));

    const pets = await listApprovedPetsForSearch();
    expect(pets[0].downloadCount).toBe(0);
    expect(pets.at(-1)).toMatchObject({ downloadCount: 11, installCount: 12, likeCount: 13 });
  });

  it("streams the full catalog once without a redundant capped query", async () => {
    streamCatalog(["newest"], ["last"]);
    mocks.executeQuery.mockResolvedValueOnce(metricsResult([["last", 42, 0, 1]]));

    const pets = await listApprovedPetsForSearch();
    expect(pets.map(pet => pet.slug)).toEqual(["newest", "last"]);
    expect(pets.at(-1)?.downloadCount).toBe(42);
    expect(mocks.streamExecuteScanQuery).toHaveBeenCalledTimes(1);
    const [sql, , params] = mocks.streamExecuteScanQuery.mock.calls[0];
    expect(sql).toContain("WHERE status = $status");
    expect(params).toEqual({ $status: TypedValues.utf8("approved") });
    expect(mocks.executeQuery).toHaveBeenCalledTimes(1);
    expect(metricsCalls()[0][1].$slugs).toEqual(TypedValues.list(Types.UTF8, ["newest", "last"]));
  });

  it("rejects incomplete streams before querying metrics", async () => {
    mocks.streamExecuteScanQuery.mockImplementation(async (_sql, consume) => {
      consume(Ydb.Table.ExecuteScanQueryPartialResult.create({ resultSet: { truncated: true } }));
    });
    await expect(listApprovedPetsForSearch()).rejects.toThrow(/incomplete/i);
    expect(metricsCalls()).toHaveLength(0);
  });

  it("keeps the newest-only list on a bounded data query", async () => {
    mocks.executeQuery.mockResolvedValueOnce(catalogResult(["first"]))
      .mockResolvedValueOnce(metricsResult([["first", 7, 8, 9]]));
    expect(await listApprovedPets()).toMatchObject([{ slug: "first", downloadCount: 7 }]);
    expect(mocks.executeQuery.mock.calls[0][0]).toContain("LIMIT 200");
    expect(mocks.streamExecuteScanQuery).not.toHaveBeenCalled();
  });

  it("maps reordered counters by slug, preserving catalog order and missing defaults", async () => {
    serveCatalog(["first", "missing", "last"], [["last", 7, 8, 9], ["first", 4_294_967_295, 0, 3]]);
    const pets = await listApprovedPetsForSearch();
    expect(pets.map(({ slug, downloadCount, installCount, likeCount }) => ({
      slug, downloadCount, installCount, likeCount,
    }))).toEqual([
      { slug: "first", downloadCount: 4_294_967_295, installCount: 0, likeCount: 3 },
      { slug: "missing", downloadCount: 0, installCount: 0, likeCount: 0 },
      { slug: "last", downloadCount: 7, installCount: 8, likeCount: 9 },
    ]);
    expect(pets.every((pet) => pet.status === "approved")).toBe(true);
  });

  it("skips metrics for an empty catalog", async () => {
    serveCatalog([]);
    await expect(listApprovedPetsForSearch()).resolves.toEqual([]);
    expect(metricsCalls()).toHaveLength(0);
  });

  it.each(["JSON", "TOON"])("reads metrics only for the ranked %s page", async format => {
    const otherPets = Array.from({ length: 1001 }, (_, i) => `pet-${i}`);
    serveCatalog(["blue-orbit", ...otherPets, "orbit-otter", "orbit"], [["orbit-otter", 42, 3, 5]]);

    const get = format === "JSON" ? getPets : getToonPets;
    const response = await get(new Request("https://pets.example/api/pets?q=orbit&page=2&pageSize=1"));
    const body = format === "JSON" ? await response.json() : decode(await response.text());
    expect(body).toMatchObject({
      total: 1,
      pagination: { page: 2, totalItems: 3, totalPages: 3 },
      pets: [{ slug: "orbit-otter", downloadCount: 42, installCount: 3, likeCount: 5 }],
    });
    expect(metricsCalls().map(([, params]) => params)).toEqual([
      { $slugs: TypedValues.list(Types.UTF8, ["orbit-otter"]) },
    ]);
  });

  it("skips metrics for an out-of-range page and a stale ranking", async () => {
    serveCatalog(["orbit"]);
    const empty = await getPets(new Request("https://pets.example/api/pets?page=2"));
    expect(await empty.json()).toMatchObject({ pets: [], pagination: { totalItems: 1 } });
    const stale = await getPets(new Request("https://pets.example/api/pets?q=orbit", {
      headers: { "X-Codex-Pets-Catalog-Ranking": "stale" },
    }));
    expect(stale.status).toBe(409);
    expect(metricsCalls()).toHaveLength(0);
  });

  it("skips metrics for agent search, manifests and tag lists", async () => {
    serveCatalog(["orbit"]);
    const result = await searchApprovedPets({ q: "orbit" });
    expect(result.pets).toMatchObject([{ slug: "orbit" }]);
    expect(result.pets[0]).not.toHaveProperty("downloadCount");
    for (const get of [getManifest, getToonManifest, getTags, getToonTags]) {
      expect((await get()).status).toBe(200);
    }
    expect(metricsCalls()).toHaveLength(0);
  });

  it("keeps the original nonzero mock counters when serving a page without YDB", async () => {
    vi.stubEnv("CODEX_PETS_DATA_SOURCE", "mock");
    const response = await getPets(new Request("https://pets.example/api/pets?q=orbit-otter&pageSize=1"));
    expect((await response.json()).pets).toMatchObject([
      { slug: "orbit-otter", downloadCount: 37, installCount: 18, likeCount: 12 },
    ]);
    expect(mocks.withSession).not.toHaveBeenCalled();
  });

  it("skips all queries when YDB is not configured", async () => {
    mocks.isYdbConfigured.mockReturnValue(false);
    await expect(listApprovedPetsForSearch()).resolves.toEqual([]);
    expect(mocks.executeQuery).not.toHaveBeenCalled();
    expect(mocks.streamExecuteScanQuery).not.toHaveBeenCalled();
  });
});
