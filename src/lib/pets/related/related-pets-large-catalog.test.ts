import { describe, expect, it, vi } from "vitest";

import { createRelatedPetAnnotationsRepository } from "@/lib/pets/related/related-pets-annotations-repository";
import { createRelatedPetsRepository } from "@/lib/pets/related/related-pets-repository";
import { createSearchCaptionsRepository } from "@/lib/pets/search/search-captions-repository";
import { createSearchEmbeddingsRepository } from "@/lib/pets/search/search-embeddings-repository";

const values = {
  utf8: (value: string) => value,
  uint32: (value: number) => value,
  bytes: (value: Buffer) => value,
  json: (value: string) => value,
};

const keys = Array.from({ length: 1_025 }, (_, i) => `pet-${String(i).padStart(4, "0")}`);
function row(...fields: string[]) {
  return { items: fields.map(textValue => ({ textValue })) };
}

function repositories(execute: (sql: string, params: Record<string, unknown>) => Promise<unknown>) {
  const deps = { isConfigured: () => true, values, execute };
  return {
    embeddings: createSearchEmbeddingsRepository(deps),
    annotations: createRelatedPetAnnotationsRepository(deps),
    captions: createSearchCaptionsRepository(deps),
    related: createRelatedPetsRepository({
      ...deps,
      transaction: async () => { throw new Error("Unexpected write"); },
    }),
  };
}

describe("complete related ranking reads", () => {
  it.each(["embeddings", "annotations", "captions", "snapshots"] as const)(
    "loads every %s row past the Table Service cap without repeating the boundary",
    async kind => {
      const column = kind === "snapshots" ? "source_slug" : "pet_slug";
      const execute = vi.fn(async (sql: string, params: Record<string, unknown>) => {
        const after = params.$after_slug;
        if (after !== undefined) expect(sql).toContain(`${column} > $after_slug`);
        const rest = keys.filter(key => typeof after !== "string" || key > after);
        const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1] ?? Infinity);
        const rows = rest.slice(0, Math.min(1_000, limit)).map(key => {
          if (kind === "snapshots") return row("generation", key, "revision", "[]", "time");
          if (kind === "embeddings") return row("revision", key, "hash");
          return row(key, "hash");
        });
        return { resultSets: [{ rows, truncated: Math.min(rest.length, limit) > 1_000 }] };
      });
      const repo = repositories(execute);
      if (kind === "snapshots") {
        const snapshots = await repo.related.listSnapshots("generation");
        expect(snapshots.map(item => item.sourceSlug)).toEqual(keys);
      } else {
        const records = kind === "embeddings"
          ? await repo.embeddings.listRawByRevision("revision")
          : await repo[kind].listByRevision("revision");
        expect(records.map(item => item.slug)).toEqual(keys);
      }
      for (const [sql, params] of execute.mock.calls) {
        expect(sql).toContain(`ORDER BY ${column}`);
        expect(Object.values(params)).toContain(kind === "snapshots" ? "generation" : "revision");
      }
    },
  );

  it("keeps all rows when the last nonempty page is full", async () => {
    const execute = vi.fn(async (sql: string, params: Record<string, unknown>) => {
      const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1]);
      const rows = params.$after_slug ? [] : keys.slice(0, limit).map(key => row(key, "hash"));
      return { resultSets: [{ rows }] };
    });
    const captions = await repositories(execute).captions.listByRevision("revision");
    expect(captions.length).toBeGreaterThan(0);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1][1].$after_slug).toBe(captions.at(-1)?.slug);
  });

  it("stops when the last slug of a full page does not advance", async () => {
    let calls = 0;
    const repo = repositories(async (sql, params) => {
      if (++calls > 2) throw new Error("Repeated the same query");
      const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1]);
      const start = params.$after_slug ? limit : 0;
      const rows = keys.slice(start, start + limit).map(key => row(key, "hash"));
      if (typeof params.$after_slug === "string") rows[rows.length - 1] = row(params.$after_slug);
      return { resultSets: [{ rows }] };
    });
    await expect(repo.captions.listByRevision("revision")).rejects.toThrow(/slug page/i);
  });

  it.each([
    ["truncated", { resultSets: [{ rows: [row("tail")], truncated: true }] }],
    ["missing", { resultSets: [] }],
    ["extra", { resultSets: [{ rows: [] }, { rows: [] }] }],
    ["overlapping", { resultSets: [{ rows: [row(keys[0])] }] }],
  ] as const)("rejects a %s page after a complete batch", async (_, next) => {
    const repo = repositories(async (sql, params) => {
      if (params.$after_slug) return next;
      const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1]);
      return { resultSets: [{ rows: keys.slice(0, limit).map(key => row(key, "hash")) }] };
    });
    await expect(repo.captions.listByRevision("revision")).rejects.toThrow(/slug page/i);
  });
});
