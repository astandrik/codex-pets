import type { Session } from "ydb-sdk";
import { z } from "zod";

import { CATALOG_PAGE_SIZE } from "@/lib/pets/pagination";
import { ExecuteQuerySettings, TypedValues } from "@/lib/ydb/client";
import { rowsFromResult, textAt, uintAt } from "@/lib/ydb/result";
import { TABLES } from "@/lib/ydb/schema";
import { withSdkManagedTransaction } from "@/lib/ydb/transaction";

const keySchema = z.tuple([z.string(), z.string(), z.string().min(1)]);
const startsSchema = z.array(keySchema);
type ProfileKey = z.infer<typeof keySchema>;
type Execute = (sql: string, params: NonNullable<Parameters<Session["executeQuery"]>[1]>) => Promise<unknown>;
const batchSize = 480;

function checkedRows(result: unknown) {
  const sets = result && typeof result === "object" && "resultSets" in result
    ? result.resultSets
    : undefined;
  if (!Array.isArray(sets) || sets.length !== 1 || sets[0]?.truncated || !Array.isArray(sets[0]?.rows)) {
    throw new Error("Incomplete profile results");
  }
  return rowsFromResult(result);
}

function keyAt(row: ReturnType<typeof rowsFromResult>[number]): ProfileKey {
  return [textAt(row, 0), textAt(row, 1), textAt(row, 2)];
}

function ownerParams(ownerId: string) {
  return { $owner_id: TypedValues.utf8(ownerId), $status: TypedValues.utf8("approved") };
}

const keyDeclarations = `
DECLARE $approved_at AS Utf8;
DECLARE $created_at AS Utf8;
DECLARE $start_slug AS Utf8;`;

function keyParams([approvedAt, createdAt, slug]: ProfileKey) {
  return {
    $approved_at: TypedValues.utf8(approvedAt),
    $created_at: TypedValues.utf8(createdAt),
    $start_slug: TypedValues.utf8(slug),
  };
}

// Read the index through the writer's transaction, including its own status change.
// A strict continuation avoids counting the last row of the previous batch twice.
export async function collectProfilePagination(execute: Execute, ownerId: string) {
  const starts: ProfileKey[] = [];
  let total = 0;
  let after: ProfileKey | undefined;
  for (;;) {
    const rows = checkedRows(await execute(`
DECLARE $owner_id AS Utf8;
DECLARE $status AS Utf8;
${after ? keyDeclarations : ""}
SELECT approved_at, created_at, slug
FROM ${TABLES.pets}
WHERE owner_id = $owner_id AND status = $status
${after ? "AND (approved_at, created_at, slug) < ($approved_at, $created_at, $start_slug)" : ""}
ORDER BY approved_at DESC, created_at DESC, slug DESC
LIMIT ${batchSize};`, {
      ...ownerParams(ownerId),
      ...(after ? keyParams(after) : {}),
    }));
    for (const row of rows) {
      if (total % CATALOG_PAGE_SIZE === 0) starts.push(keySchema.parse(keyAt(row)));
      total += 1;
    }
    if (rows.length < batchSize) break;
    const last = keySchema.parse(keyAt(rows[rows.length - 1]));
    if (after?.[2] === last[2]) throw new Error("Profile pagination cursor did not advance");
    after = last;
  }
  return { total, starts };
}

export async function rebuildProfilePagination(execute: Execute, ownerId: string) {
  const { total, starts } = await collectProfilePagination(execute, ownerId);
  await execute(`
DECLARE $owner_id AS Utf8;
DECLARE $approved_count AS Uint64;
DECLARE $page_size AS Uint32;
DECLARE $starts AS Utf8;
UPSERT INTO ${TABLES.profilePagination}
(owner_id, approved_count, page_size, page_starts_json)
VALUES ($owner_id, $approved_count, $page_size, $starts);`, {
    $owner_id: TypedValues.utf8(ownerId),
    $approved_count: TypedValues.uint64(total),
    $page_size: TypedValues.uint32(CATALOG_PAGE_SIZE),
    $starts: TypedValues.utf8(JSON.stringify(starts)),
  });
}

const pageQuery = `
DECLARE $owner_id AS Utf8;
DECLARE $status AS Utf8;
${keyDeclarations}
SELECT slug, display_name, description, spritesheet_url, kind, tags_json, public_author_email,
       approved_at, created_at
FROM ${TABLES.pets}
WHERE owner_id = $owner_id AND status = $status
  AND (approved_at, created_at, slug) <= ($approved_at, $created_at, $start_slug)
ORDER BY approved_at DESC, created_at DESC, slug DESC
LIMIT ${CATALOG_PAGE_SIZE};`;

export function readApprovedProfilePage(ownerId: string, page: number) {
  // Both reads must see the same version even when moderation shifts every page.
  return withSdkManagedTransaction(async (session, tx) => {
    const settings = new ExecuteQuerySettings().withKeepInCache(true);
    const [row] = checkedRows(await session.executeQuery(`
DECLARE $owner_id AS Utf8;
SELECT approved_count, page_size, page_starts_json
FROM ${TABLES.profilePagination}
WHERE owner_id = $owner_id;`, { $owner_id: TypedValues.utf8(ownerId) }, tx, settings));
    if (!row) return { total: 0, rows: [] };

    const total = uintAt(row, 0);
    const parsed = startsSchema.safeParse(JSON.parse(textAt(row, 2)));
    if (!Number.isSafeInteger(total) || uintAt(row, 1) !== CATALOG_PAGE_SIZE ||
        !parsed.success || parsed.data.length !== Math.ceil(total / CATALOG_PAGE_SIZE)) {
      throw new Error("Invalid profile pagination");
    }
    const start = parsed.data[page - 1];
    if (!start) return { total, rows: [] };

    const rows = checkedRows(await session.executeQuery(pageQuery, {
      ...ownerParams(ownerId), ...keyParams(start),
    }, tx, settings));
    const remaining = total - (page - 1) * CATALOG_PAGE_SIZE;
    if (rows.length !== Math.min(CATALOG_PAGE_SIZE, remaining) ||
        textAt(rows[0], 0) !== start[2] || textAt(rows[0], 7) !== start[0] || textAt(rows[0], 8) !== start[1]) {
      throw new Error("Incomplete profile page");
    }
    return { total, rows };
  }, "Unable to start profile read.");
}
