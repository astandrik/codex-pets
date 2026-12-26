import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";
import { type AlterTableDescription, type AlterTableSettings, Ydb } from "ydb-sdk";

const { up } = await import(
  new URL("./20261226_001_add_catalog_and_approval_indexes.mjs", import.meta.url).href
);
const { STATUS_READY, STATUS_BUILDING } = Ydb.Table.TableIndexDescription.Status;
const expected = [
  ["codex_pet_approval_preparations", "by_status_attempt", ["status", "next_attempt_at", "created_at"]],
  ["codex_pet_approval_preparations", "by_pet_created", ["pet_id", "created_at"]],
  ["codex_pets", "by_id", ["id"]],
  ["codex_pets", "by_owner_created", ["owner_id", "created_at"]],
] as const;

function fixture() {
  const indexes = new Map<string, Ydb.Table.ITableIndexDescription[]>();
  const alterTable = vi.fn(async (table: string, change: AlterTableDescription, settings: AlterTableSettings) => {
    expect(settings.operationParams?.operationMode).toBe(Ydb.Operations.OperationParams.OperationMode.SYNC);
    expect(change.addIndexes).toHaveLength(1);
    const [index] = change.addIndexes;
    expect(index.globalIndex).toBeTruthy();
    indexes.set(table, [...(indexes.get(table) ?? []), { ...index, status: STATUS_READY }]);
  });
  const session = {
    alterTable,
    describeTable: async (table: string) => ({ indexes: indexes.get(table) ?? [] }),
  };
  return {
    indexes,
    alterTable,
    withSession: (callback: (s: typeof session) => Promise<unknown>) => callback(session),
  };
}

describe("catalog and approval indexes", () => {
  it("builds the same synchronous keys as a fresh schema and tolerates a replay", async () => {
    const schema = readFileSync(new URL("../schema.yql", import.meta.url), "utf8");
    const db = fixture();
    await up(db);
    await up(db);
    expect(db.alterTable).toHaveBeenCalledTimes(expected.length);
    for (const [table, name, keys] of expected) {
      const index = db.indexes.get(table)?.find((item) => item.name === name);
      expect(index?.indexColumns).toEqual(keys);
      const tableSql = schema.split(`CREATE TABLE ${table} (`)[1].split(");")[0];
      expect(tableSql).toContain(`INDEX ${name} GLOBAL SYNC ON (${keys.join(", ")}),`);
    }
  });

  it("refuses to record a build that has not become visible", async () => {
    const db = fixture();
    db.alterTable.mockResolvedValueOnce(undefined);
    await expect(up(db)).rejects.toThrow("by_status_attempt");
    expect(db.alterTable).toHaveBeenCalledOnce();
  });

  it.each([
    { indexColumns: ["created_at", "status", "next_attempt_at"] },
    { dataColumns: ["lease_until"] },
    { globalIndex: null, globalAsyncIndex: {} },
    { status: STATUS_BUILDING },
  ])("stops on an incompatible or unfinished index %o", async (change) => {
    const db = fixture();
    db.indexes.set("codex_pet_approval_preparations", [{
      name: "by_status_attempt", indexColumns: ["status", "next_attempt_at", "created_at"],
      globalIndex: {}, status: STATUS_READY, ...change,
    }]);
    await expect(up(db)).rejects.toThrow("by_status_attempt");
    expect(db.alterTable).not.toHaveBeenCalled();
  });
});
