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
  executeQuery: vi.fn().mockResolvedValue({ resultSets: [{ rows: [] }] }),
}));

vi.mock("@/lib/ydb/client", async (original) => ({
  ...await original<typeof import("@/lib/ydb/client")>(),
  isYdbConfigured: () => true,
  withSession: (callback: (s: typeof session) => Promise<unknown>) => callback(session),
}));

afterEach(() => {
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

it("reads the full approved count and only this page's public fields and metrics", async () => {
  vi.stubEnv("CODEX_PETS_DATA_SOURCE", "ydb");
  session.executeQuery.mockResolvedValueOnce({ resultSets: [
    { rows: [{ items: [{ uint64Value: "217" }] }] },
    { rows: [{ items: ["last", "Last pet", "Details", "/sheet.webp", "object", '["tag"]', ""]
      .map(textValue => ({ textValue })) }] },
  ] });
  const { pets, total } = await getApprovedPetPageForOwner(profile, 10);
  expect(total).toBe(217);
  expect(pets).toEqual([expect.objectContaining({
    slug: "last", displayName: "Last pet", kind: "object", tags: ["tag"],
    ownerName: "Owner", ownerProfileSlug: "owner", publicAuthorEmail: null, status: "approved",
  })]);
  expect(session.executeQuery).toHaveBeenCalledTimes(2);
  const [[sql, params, , settings], [metrics, keys]] = session.executeQuery.mock.calls;
  expect(sql.match(/owner_id = \$owner_id AND status = \$status/g)).toHaveLength(2);
  expect(sql).toContain("COUNT(*)");
  expect(sql).toContain("ORDER BY approved_at DESC, created_at DESC, slug DESC");
  expect(sql).toContain("LIMIT 24 OFFSET $offset");
  expect(sql).not.toMatch(/owner_email|contact_email|rejection_reason/);
  expect(params.$status.value.textValue).toBe("approved");
  expect(params.$owner_id.value.textValue).toBe("owner");
  expect(Number(params.$offset.value.uint64Value)).toBe(216);
  expect(settings.keepInCache).toBe(true);
  expect(metrics).toContain("FROM codex_pet_metrics");
  expect(keys.$slugs.value.items).toHaveLength(1);
});

it("rejects incomplete profile results instead of showing an incorrect count", async () => {
  vi.stubEnv("CODEX_PETS_DATA_SOURCE", "ydb");
  session.executeQuery.mockResolvedValueOnce({resultSets: [
    { rows: [{ items: [{ uint64Value: "201" }] }] }, { rows: [], truncated: true },
  ]});
  await expect(getApprovedPetPageForOwner(profile, 1)).rejects.toThrow("Incomplete profile");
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
