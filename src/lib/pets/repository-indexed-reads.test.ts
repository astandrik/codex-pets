import { afterEach, expect, it, vi } from "vitest";

import {
  claimNextApprovalPreparation,
  getLatestApprovalPreparationForPet,
} from "@/lib/pets/approval-preparations-repository";
import {
  getPetForApprovalPreparationById,
  listApprovedPetsForOwner,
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
    listApprovedPetsForOwner,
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
