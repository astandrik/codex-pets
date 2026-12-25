import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PublicPet } from "@/lib/pets/types";

const readCatalog = vi.hoisted(() => vi.fn<() => Promise<PublicPet[]>>());
vi.mock("@/lib/pets/repository", () => ({ listApprovedPetsForSearch: readCatalog }));

const snapshotModule = () => import("@/lib/pets/catalog-snapshot-server");

describe("approved gallery snapshot cache", () => {
  beforeEach(() => {
    vi.stubGlobal(Symbol.for("codex-pets.approved-catalog"), undefined);
    vi.useFakeTimers({ toFake: ["Date"] });
    readCatalog.mockReset().mockResolvedValue([]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("shares cold loads and refreshes across route bundles for 60 seconds after completion", async () => {
    const { getApprovedPetsCatalogSnapshot: page } = await snapshotModule();
    vi.resetModules();
    const { getApprovedPetsCatalogSnapshot: api } = await snapshotModule();
    const load = Promise.withResolvers<PublicPet[]>();
    readCatalog.mockReturnValueOnce(load.promise);
    const first = page();
    vi.advanceTimersByTime(65_000);
    const second = api();
    load.resolve([]);
    expect(await first).toEqual(await second);
    vi.advanceTimersByTime(59_999);
    await page();
    expect(readCatalog).toHaveBeenCalledOnce();

    vi.advanceTimersByTime(1);
    await Promise.all([page(), api(), page()]);
    expect(readCatalog).toHaveBeenCalledTimes(2);
  });

  it("drops a failed refresh and retries without serving stale or partial data", async () => {
    const { getApprovedPetsCatalogSnapshot: read } = await snapshotModule();
    await read();
    vi.advanceTimersByTime(60_000);
    readCatalog.mockRejectedValueOnce(new Error("Incomplete public profile batch"));
    const results = await Promise.allSettled([read(), read()]);
    expect(results.map(result => result.status)).toEqual(["rejected", "rejected"]);
    expect(readCatalog).toHaveBeenCalledTimes(2);
    expect((await read()).pets).toEqual([]);
    await read();
    expect(readCatalog).toHaveBeenCalledTimes(3);
  });

  it("does not let an older source replace the current snapshot when its read finishes last", async () => {
    const { getApprovedPetsCatalogSnapshot: read } = await snapshotModule();
    const load = Promise.withResolvers<PublicPet[]>();
    readCatalog.mockReturnValueOnce(load.promise);
    vi.stubEnv("CODEX_PETS_DATA_SOURCE", "mock");
    const mock = read();
    vi.stubEnv("CODEX_PETS_DATA_SOURCE", "ydb");
    const current = await read();
    load.resolve([]);
    await mock;
    expect(await read()).toBe(current);
    expect(readCatalog).toHaveBeenCalledTimes(2);
  });
});
