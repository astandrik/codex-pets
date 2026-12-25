import { rowsFromResult, textAt } from "@/lib/ydb/result";

// Leave headroom under both the 1,000-row cap and the 16 MiB SDK message
// limit, including revisions with 3,072-dimensional Float32 vectors.
const PAGE_SIZE = 500;

type Reader<Value> = {
  execute: (statement: string, params: Record<string, Value>) => Promise<unknown>;
  values: { utf8: (value: string) => Value };
};

// The query ends in a WHERE clause fixing any key prefix before the slug.
// Reuse the caller's executor so revision checks stay inside their transaction.
export async function readSlugPages<Value>(
  reader: Reader<Value>,
  query: string,
  params: Record<string, Value>,
  { column = "pet_slug", index = 0 }: {
    column?: "slug" | "pet_slug" | "source_slug";
    index?: number;
  } = {},
) {
  const rows: ReturnType<typeof rowsFromResult> = [];
  let after: string | undefined;
  for (;;) {
    const statement = after === undefined
      ? query
      : `DECLARE $after_slug AS Utf8;\n${query} AND ${column} > $after_slug`;
    const result = await reader.execute(
      `${statement}\nORDER BY ${column} LIMIT ${PAGE_SIZE};`,
      after === undefined ? params : { ...params, $after_slug: reader.values.utf8(after) },
    );
    const sets = result && typeof result === "object" && "resultSets" in result
      ? result.resultSets
      : undefined;
    if (!Array.isArray(sets) || sets.length !== 1 || !sets[0] || sets[0].truncated) {
      throw new Error("Incomplete slug page");
    }
    const page = rowsFromResult(result);
    if (!page.length) return rows;
    const last = textAt(page[page.length - 1], index);
    if (
      page.length > PAGE_SIZE ||
      (after !== undefined && (textAt(page[0], index) <= after || last <= after))
    ) {
      throw new Error("Invalid slug page boundary");
    }
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
    if (!last) throw new Error("Missing slug page cursor");
    after = last;
  }
}
