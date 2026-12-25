import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Session, Ydb } from "ydb-sdk";

import { listPublicUserProfilesByIds } from "@/lib/auth/repository";
import { TypedValues, Types } from "@/lib/ydb/client";

type Work = (session: Pick<Session, "executeQuery">) => Promise<unknown>;
const mocks = vi.hoisted(() => ({
  executeQuery: vi.fn<Session["executeQuery"]>(),
  withSession: vi.fn<(work: Work) => Promise<unknown>>(),
}));

vi.mock("@/lib/ydb/client", async original => ({
  ...await original<typeof import("@/lib/ydb/client")>(),
  isYdbConfigured: () => true,
  withSession: mocks.withSession,
}));

function profiles(users: string[][], truncated = false) {
  return Ydb.Table.ExecuteQueryResult.create({
    resultSets: [{
      rows: users.map(fields => ({ items: fields.map(textValue => ({ textValue })) })),
      truncated,
    }],
  });
}

describe("listPublicUserProfilesByIds", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("CODEX_PETS_DATA_SOURCE", "ydb");
    mocks.withSession.mockImplementation(work => work(mocks));
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([
    [999, 1],
    [1000, 1],
    [1001, 2],
    [2100, 3],
  ])("returns active profiles for %i distinct authors in bounded key lookups", async (count, batches) => {
    const ids = Array.from({ length: count }, (_, i) => `owner-${i}`);
    for (let i = 0; i < count; i += 1000) {
      mocks.executeQuery.mockResolvedValueOnce(profiles(
        ids.slice(i, i + 1000).reverse().map(id => [id, `Name ${id}`, `slug-${id}`, `avatar-${id}`]),
      ));
    }

    const result = await listPublicUserProfilesByIds(["", " owner-0 ", ...ids, " ", ids[0]]);
    expect(result.size).toBe(count);
    const last = ids[count - 1];
    expect(result.get(last)).toEqual({
      userId: last,
      displayName: `Name ${last}`,
      profileSlug: `slug-${last}`,
      avatarUrl: `/api/users/avatars/avatar-${last}`,
    });
    const calls = mocks.executeQuery.mock.calls;
    expect(calls).toHaveLength(batches);
    expect(new Set(calls.map(([query]) => query)).size).toBe(1);
    for (const [i, [query, params, , settings]] of calls.entries()) {
      expect(query).toContain("user_id IN $user_ids");
      expect(query).toContain("status = $status");
      expect(query).not.toMatch(/password_hash|email/);
      expect(params).toEqual({
        $user_ids: TypedValues.list(Types.UTF8, ids.slice(i * 1000, (i + 1) * 1000)),
        $status: TypedValues.utf8("active"),
      });
      expect(settings?.keepInCache).toBe(true);
    }
  });

  it("omits missing and slugless users and preserves a missing avatar", async () => {
    mocks.executeQuery.mockResolvedValueOnce(profiles([
      ["blank", "Blank", "", "avatar"],
      ["known", "Current name", "current-slug", ""],
    ]));
    const result = await listPublicUserProfilesByIds(["known", "missing", "blank"]);
    expect([...result.values()]).toEqual([
      { userId: "known", displayName: "Current name", profileSlug: "current-slug", avatarUrl: null },
    ]);
  });

  it("skips empty keys", async () => {
    expect((await listPublicUserProfilesByIds(["", "  "])).size).toBe(0);
    expect(mocks.withSession).not.toHaveBeenCalled();
  });

  it.each([
    ["truncated", profiles([["partial", "Partial", "partial", ""]], true)],
    ["missing", Ydb.Table.ExecuteQueryResult.create({ resultSets: [] })],
    ["extra", Ydb.Table.ExecuteQueryResult.create({ resultSets: [{}, {}] })],
  ] as const)("rejects a %s result set even after a complete batch", async (_, result) => {
    const ids = Array.from({ length: 1000 }, (_, i) => `user-${i}`);
    mocks.executeQuery
      .mockResolvedValueOnce(profiles([["user-0", "First", "first", ""]]))
      .mockResolvedValueOnce(result);
    await expect(listPublicUserProfilesByIds([...ids, "partial"])).rejects.toThrow(/incomplete/i);
  });

  it("discards profiles from a failed attempt when the session retries", async () => {
    const ids = Array.from({ length: 1001 }, (_, i) => `user-${i}`);
    mocks.executeQuery
      .mockResolvedValueOnce(profiles([["user-0", "Stale", "old", ""]]))
      .mockRejectedValueOnce(new Error("session unavailable"))
      .mockResolvedValueOnce(profiles([]))
      .mockResolvedValueOnce(profiles([["user-1000", "New", "new", ""]]));
    mocks.withSession.mockImplementationOnce(work => work(mocks).catch(() => work(mocks)));

    const result = await listPublicUserProfilesByIds(ids);
    expect([...result.keys()]).toEqual(["user-1000"]);
  });
});
