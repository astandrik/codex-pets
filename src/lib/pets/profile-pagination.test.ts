import { describe, expect, it, vi } from "vitest";

import { CATALOG_PAGE_SIZE } from "@/lib/pets/pagination";
import { collectProfilePagination, rebuildProfilePagination } from "@/lib/pets/profile-pagination";
import { TypedValues } from "@/lib/ydb/client";

function key(index: number) {
  return ["2026-12-26", "2026-12-25", `pet-${String(2000 - index).padStart(4, "0")}`];
}

function rows(start: number, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    items: key(start + i).map(textValue => ({ textValue })),
  }));
}

describe("profile page boundaries", () => {
  it.each([0, 1, 23, 24, 25, 480, 481, 1388])("rebuilds %i approved entries in bounded batches", async count => {
    let offset = 0;
    const execute = vi.fn(async (query: string, params: Record<string, unknown>) => {
      expect(params.$owner_id).toEqual(TypedValues.utf8("owner"));
      expect(params.$status).toEqual(TypedValues.utf8("approved"));
      expect(query).toContain("ORDER BY approved_at DESC, created_at DESC, slug DESC");
      expect(query).not.toContain("OFFSET");
      if (offset > 0) {
        expect(query).toContain("(approved_at, created_at, slug) < (");
        expect(params.$start_slug).toEqual(TypedValues.utf8(key(offset - 1)[2]));
      } else {
        expect(params).not.toHaveProperty("$start_slug");
      }
      const limit = Number(/LIMIT (\d+)/.exec(query)?.[1]);
      expect(limit).toBeGreaterThan(0);
      expect(limit).toBeLessThan(1000);
      const page = rows(offset, Math.min(count - offset, limit));
      offset += page.length;
      return { resultSets: [{ rows: page }] };
    });
    const result = await collectProfilePagination(execute, "owner");
    expect(result.total).toBe(count);
    expect(result.starts).toEqual(
      Array.from({ length: Math.ceil(count / CATALOG_PAGE_SIZE) }, (_, i) => key(i * CATALOG_PAGE_SIZE)),
    );
  });

  it("clears every old boundary when the last approved pet is removed", async () => {
    const execute = vi.fn().mockResolvedValue({resultSets: [{rows: []}]});
    await rebuildProfilePagination(execute, "empty");
    expect(execute).toHaveBeenLastCalledWith(expect.stringContaining("UPSERT INTO codex_profile_pagination"), {
      $owner_id: TypedValues.utf8("empty"),
      $approved_count: TypedValues.uint64(0),
      $page_size: TypedValues.uint32(CATALOG_PAGE_SIZE),
      $starts: TypedValues.utf8("[]"),
    });
  });

  it("never persists an incomplete batch", async () => {
    const execute = vi.fn().mockResolvedValue({resultSets: [{ rows: rows(0, 10), truncated: true }]});
    await expect(rebuildProfilePagination(execute, "owner")).rejects.toThrow("Incomplete profile");
    expect(execute).toHaveBeenCalledOnce();
  });
});
