import { describe, expect, it } from "vitest";

import { createSearchEmbeddingsRepository } from "@/lib/pets/search/search-embeddings-repository";

const values = {
  utf8: (value: string) => ({ textValue: value }),
  uint32: (value: number) => ({ uint32Value: value }),
  bytes: (value: Buffer) => ({ bytesValue: value }),
};

describe("search embeddings repository", () => {
  it("lists raw rows for one revision without filtering malformed vectors", async () => {
    const statements: Array<{
      statement: string;
      params: Record<string, unknown>;
    }> = [];
    const malformedEmbedding = Buffer.from([0xff, 0x00]);
    const repository = createSearchEmbeddingsRepository({
      isConfigured: () => true,
      values,
      execute: async (statement, params) => {
        statements.push({ statement, params });
        return {
          resultSets: [
            {
              rows: [
                {
                  items: [
                    { textValue: "model-v1" },
                    { textValue: "velvet-byte" },
                    { textValue: "source-hash" },
                    { uint32Value: 0 },
                    { bytesValue: malformedEmbedding },
                    { textValue: "2026-08-03T10:00:00.000Z" },
                  ],
                },
              ],
            },
          ],
        };
      },
    });

    await expect(repository.listRawByRevision("model-v1")).resolves.toEqual([
      {
        modelRevision: "model-v1",
        slug: "velvet-byte",
        sourceHash: "source-hash",
        dimensions: 0,
        embedding: malformedEmbedding,
        updatedAt: "2026-08-03T10:00:00.000Z",
      },
    ]);
    expect(statements[0]?.statement).toContain(
      "WHERE model_revision = $model_revision",
    );
    expect(statements[0]?.statement).toContain("embedding");
    expect(statements[0]?.params).toEqual({
      $model_revision: { textValue: "model-v1" },
    });
  });

  it("runs exact cosine search and maps stored source hashes", async () => {
    const statements: Array<{ statement: string; params: Record<string, unknown> }> = [];
    const repository = createSearchEmbeddingsRepository({
      isConfigured: () => true,
      values,
      execute: async (statement, params) => {
        statements.push({ statement, params });
        return {
          resultSets: [
            {
              rows: [
                {
                  items: [
                    { textValue: "velvet-byte" },
                    { textValue: "source-hash" },
                    { floatValue: 0.875 },
                  ],
                },
              ],
            },
          ],
        };
      },
    });

    const matches = await repository.findSimilar({
      modelRevision: "model-v1",
      dimensions: 2,
      embedding: [1, 0.5],
    });

    expect(matches).toEqual([
      { slug: "velvet-byte", sourceHash: "source-hash", score: 0.875 },
    ]);
    expect(statements[0]?.statement).toContain("Knn::CosineSimilarity");
    expect(statements[0]?.statement).toContain("ORDER BY pet_slug LIMIT");
    expect(statements[0]?.params.$query_embedding).toMatchObject({
      bytesValue: expect.any(Buffer),
    });
    const queryVector = (
      statements[0]?.params.$query_embedding as { bytesValue: Buffer }
    ).bytesValue;
    expect(queryVector).toHaveLength(2 * Float32Array.BYTES_PER_ELEMENT + 1);
    expect(queryVector.at(-1)).toBe(0x01);
  });

  it("orders the complete result by score across slug pages, including ties", async () => {
    const records = Array.from({ length: 1_025 }, (_, index) => ({
      slug: `pet-${String(index).padStart(4, "0")}`,
      sourceHash: `hash-${index}`,
      score: index === 0 || index === 1_000 ? 1 : index / 1_025,
    }));
    let start = 0;
    const repository = createSearchEmbeddingsRepository({
      isConfigured: () => true,
      values,
      execute: async (sql, params) => {
        expect(sql).toContain("model_revision = $model_revision");
        expect(sql).toContain("dimensions = $dimensions");
        expect(params).toMatchObject({
          $model_revision: values.utf8("model-v1"),
          $dimensions: values.uint32(2),
          $query_embedding: { bytesValue: expect.any(Buffer) },
        });
        if (start > 0) {
          expect(params.$after_slug).toEqual(values.utf8(records[start - 1].slug));
          expect(sql).toContain("pet_slug > $after_slug");
        }
        const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1] ?? Infinity);
        const page = records.slice(start, start + limit);
        const rows = page.slice(0, 1_000).map(({ slug, sourceHash, score }) => ({
          items: [values.utf8(slug), values.utf8(sourceHash), { floatValue: score }],
        }));
        start += rows.length;
        return { resultSets: [{ rows, truncated: page.length > 1_000 }] };
      },
    });

    const matches = await repository.findSimilar({
      modelRevision: "model-v1", dimensions: 2, embedding: [1, 0],
    });
    expect(matches).toHaveLength(records.length);
    expect(matches).toEqual(records.toSorted((a, b) => b.score - a.score));
  });

  it("rejects a truncated similarity page instead of returning partial matches", async () => {
    const repository = createSearchEmbeddingsRepository({
      isConfigured: () => true,
      values,
      execute: async (sql, params) => {
        const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1] ?? 1_000);
        if (params.$after_slug) return { resultSets: [{ rows: [], truncated: true }] };
        const rows = Array.from({ length: limit }, (_, index) => ({
          items: [values.utf8(`pet-${String(index).padStart(4, "0")}`), values.utf8("hash"), { floatValue: 1 }],
        }));
        return { resultSets: [{ rows }] };
      },
    });
    await expect(repository.findSimilar({
      modelRevision: "model-v1", dimensions: 2, embedding: [1, 0],
    })).rejects.toThrow("Incomplete slug page");
  });

  it("upserts, reads, and deletes versioned embeddings", async () => {
    const statements: Array<{ statement: string; params: Record<string, unknown> }> = [];
    const repository = createSearchEmbeddingsRepository({
      isConfigured: () => true,
      values,
      execute: async (statement, params) => {
        statements.push({ statement, params });
        if (statement.includes("SELECT source_hash")) {
          return {
            resultSets: [
              {
                rows: [
                  {
                    items: [
                      { textValue: "source-hash" },
                      { uint32Value: 2 },
                    ],
                  },
                ],
              },
            ],
          };
        }
        return { resultSets: [] };
      },
    });

    await repository.upsert({
      modelRevision: "model-v1",
      slug: "velvet-byte",
      sourceHash: "source-hash",
      dimensions: 2,
      embedding: [0.25, 0.75],
      updatedAt: "2026-07-22T12:00:00.000Z",
    });
    expect(
      await repository.getMetadata("model-v1", "velvet-byte"),
    ).toEqual({ sourceHash: "source-hash", dimensions: 2 });
    await repository.deleteBySlug("velvet-byte");

    expect(statements.some(({ statement }) => statement.includes("UPSERT INTO"))).toBe(true);
    expect(statements.some(({ statement }) => statement.includes("DELETE FROM"))).toBe(true);
  });

  it("returns no matches when YDB is not configured", async () => {
    const repository = createSearchEmbeddingsRepository({
      isConfigured: () => false,
      values,
      execute: async () => {
        throw new Error("must not execute");
      },
    });

    expect(
      await repository.findSimilar({
        modelRevision: "model-v1",
        dimensions: 2,
        embedding: [1, 0],
      }),
    ).toEqual([]);
    await expect(repository.listRawByRevision("model-v1")).resolves.toEqual(
      [],
    );
  });
});
