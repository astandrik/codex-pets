import { afterEach, expect, it, vi } from "vitest";

import {
  claimNextApprovalPreparation,
  getLatestApprovalPreparationForPet,
} from "@/lib/pets/approval-preparations-repository";
import {
  getPetForApprovalPreparationById,
  getApprovedPetPageForOwner,
  listPetsForOwner,
} from "@/lib/pets/repository";

const session = vi.hoisted(() => ({
  beginTransaction: vi.fn(async () => ({ id: "claim" })),
  commitTransaction: vi.fn(),
  rollbackTransaction: vi.fn(),
  executeQuery: vi.fn().mockResolvedValue({ resultSets: [{ rows: [] }] }),
}));

vi.mock("@/lib/ydb/client", async (original) => ({
  ...await original<typeof import("@/lib/ydb/client")>(),
  isYdbConfigured: () => true,
  withSession: (callback: (s: typeof session) => Promise<unknown>) => callback(session),
}));

afterEach(() => {
  session.executeQuery.mockReset().mockResolvedValue({ resultSets: [{ rows: [] }] });
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

it("reuses parameterized plans for different pet and owner IDs", async () => {
  vi.stubEnv("CODEX_PETS_DATA_SOURCE", "ydb");
  for (const read of [
    getPetForApprovalPreparationById,
    listPetsForOwner,
    getLatestApprovalPreparationForPet,
  ]) {
    session.executeQuery.mockClear();
    await read("first");
    await read("second");
    expect(session.executeQuery).toHaveBeenCalledTimes(2);
    const [first, second] = session.executeQuery.mock.calls;
    expect(first[0]).toBe(second[0]);
    expect(first[1]).not.toEqual(second[1]);
    for (const [, , transaction, settings] of session.executeQuery.mock.calls) {
      expect(transaction).toBeUndefined();
      expect(settings?.keepInCache).toBe(true);
    }
  }
});

const profile = {
  userId: "owner", displayName: "Owner", profileSlug: "owner", avatarUrl: null,
};

function paginationResult(total: number, starts: string[][]) {
  return { resultSets: [{ rows: [{ items: [
    { uint64Value: String(total) }, { uint32Value: 24 }, { textValue: JSON.stringify(starts) },
  ] }] }] };
}

it("seeks directly to the saved boundary and reads metrics only for this page", async () => {
  vi.stubEnv("CODEX_PETS_DATA_SOURCE", "ydb");
  const starts = Array.from({ length: 10 }, (_, n) => [
    "2026-12-20", "2026-12-18", n === 9 ? "last" : `pet-${10 - n}`,
  ]);
  session.executeQuery.mockResolvedValueOnce(paginationResult(217, starts))
    .mockResolvedValueOnce({ resultSets: [
      { rows: [{ items: ["last", "Last pet", "Details", "/sheet.webp", "object", '["tag"]', "",
        ...starts[9].slice(0, 2)].map(textValue => ({ textValue })) }] },
    ] });
  const { pets, total } = await getApprovedPetPageForOwner(profile, 10);
  expect(total).toBe(217);
  expect(pets).toEqual([expect.objectContaining({
    slug: "last", displayName: "Last pet", kind: "object", tags: ["tag"],
    ownerName: "Owner", ownerProfileSlug: "owner", publicAuthorEmail: null, status: "approved",
  })]);
  expect(session.executeQuery).toHaveBeenCalledTimes(3);
  const [[lookup, owner, firstTx, firstSettings], [sql, params, tx, settings], [metrics, keys]] =
    session.executeQuery.mock.calls;
  expect(lookup).toContain("FROM codex_profile_pagination");
  expect(owner.$owner_id.value.textValue).toBe("owner");
  expect(tx).toEqual(firstTx);
  expect(tx.txId).toBeTruthy();
  expect(firstSettings.keepInCache).toBe(true);
  expect(settings.keepInCache).toBe(true);
  expect(lookup + sql).not.toMatch(/COUNT\(|OFFSET|owner_email|contact_email|rejection_reason/i);
  expect(sql).toContain("owner_id = $owner_id AND status = $status");
  expect(sql).toContain("(approved_at, created_at, slug) <=");
  expect(sql).toContain("ORDER BY approved_at DESC, created_at DESC, slug DESC");
  expect(sql).toContain("LIMIT 24");
  expect(params.$status.value.textValue).toBe("approved");
  expect(params.$owner_id.value.textValue).toBe("owner");
  expect(params.$start_slug.value.textValue).toBe("last");
  expect(metrics).toContain("FROM codex_pet_metrics");
  expect(keys.$slugs.value.items).toHaveLength(1);
});

it("does not fetch cards or metrics past the last page or for a new owner", async () => {
  vi.stubEnv("CODEX_PETS_DATA_SOURCE", "ydb");
  session.executeQuery.mockResolvedValueOnce(paginationResult(1, [["now", "yesterday", "pet"]]));
  await expect(getApprovedPetPageForOwner(profile, 2)).resolves.toEqual({ total: 1, pets: [] });
  await expect(getApprovedPetPageForOwner(profile, 1)).resolves.toEqual({ total: 0, pets: [] });
  expect(session.executeQuery).toHaveBeenCalledTimes(2);
});

it("rejects incomplete page boundaries and truncated card data", async () => {
  vi.stubEnv("CODEX_PETS_DATA_SOURCE", "ydb");
  session.executeQuery.mockResolvedValueOnce(paginationResult(25, [["a", "b", "c"]]));
  await expect(getApprovedPetPageForOwner(profile, 1)).rejects.toThrow(/profile/i);
  session.executeQuery.mockResolvedValueOnce(paginationResult(1, [["a", "b", "c"]]))
    .mockResolvedValueOnce({ resultSets: [{ rows: [], truncated: true }] });
  await expect(getApprovedPetPageForOwner(profile, 1)).rejects.toThrow(/profile/i);
});

it("retains the claim transaction and lease check when reusing the queue plan", async () => {
  const now = "2026-12-26T00:00:00.000Z";
  const claim = await claimNextApprovalPreparation({
    workerId: "worker", now, leaseUntil: "2026-12-26T00:01:00.000Z",
  });
  expect(claim).toBeNull();
  expect(session.executeQuery).toHaveBeenCalledTimes(1);
  const [sql, params, control, settings] = session.executeQuery.mock.calls[0];
  expect(sql).toContain("lease_until = $empty OR lease_until <= $now");
  expect(params.$now.value.textValue).toBe(now);
  expect(control).toEqual({ txId: "claim" });
  expect(settings?.keepInCache).toBe(true);
  expect(session.commitTransaction).toHaveBeenCalledWith(control);
});
