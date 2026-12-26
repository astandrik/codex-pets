import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";
import { type AlterTableDescription, type AlterTableSettings, Ydb } from "ydb-sdk";

const { up } = await import(
  new URL("./20261226_002_add_profile_cards_index.mjs", import.meta.url).href
);
const { STATUS_READY, STATUS_BUILDING } = Ydb.Table.TableIndexDescription.Status;
const name = "by_owner_approved";
const keys = ["owner_id", "status", "approved_at", "created_at"];
const cover = ["display_name", "description", "spritesheet_url", "kind", "tags_json", "public_author_email"];

function fixture(indexes: Ydb.Table.ITableIndexDescription[]) {
  const alterTable = vi.fn(async (table: string, change: AlterTableDescription, settings: AlterTableSettings) => {
    expect(table).toBe("codex_pets");
    expect(settings.operationParams?.operationMode).toBe(Ydb.Operations.OperationParams.OperationMode.SYNC);
    expect(change.addIndexes).toHaveLength(1);
    expect(change.dropIndexes).toEqual([]);
    const [index] = change.addIndexes;
    expect(index.globalIndex).toBeTruthy();
    expect(index.name).toBe(name);
    expect(index.indexColumns).toEqual(keys);
    expect(index.dataColumns).toEqual(cover);
    indexes.push({ ...index, status: STATUS_READY });
  });
  const session = { alterTable, describeTable: async () => ({ indexes }) };
  return {
    alterTable,
    withSession: (callback: (s: typeof session) => Promise<unknown>) => callback(session),
  };
}

describe("public profile card index", () => {
  it("keeps the existing owner index, matches the fresh schema and tolerates replay", async () => {
    const db = fixture([{ name: "by_owner_created" }]);
    await up(db);
    await up(db);
    expect(db.alterTable).toHaveBeenCalledOnce();
    const schema = readFileSync(new URL("../schema.yql", import.meta.url), "utf8");
    expect(schema.split("CREATE TABLE codex_pets (")[1].split(");")[0].replace(/\s+/g, " "))
      .toContain(`INDEX ${name} GLOBAL SYNC ON (${keys.join(", ")}) COVER (${cover.join(", ")})`);
  });

  it.each([
    { indexColumns: [...keys].reverse() },
    { dataColumns: cover.slice(1) },
    { globalIndex: null, globalAsyncIndex: {} },
    { status: STATUS_BUILDING },
  ])("rejects conflicting or unfinished definitions %o", async change => {
    const db = fixture([{ name, indexColumns: keys, dataColumns: cover, globalIndex: {}, status: STATUS_READY, ...change }]);
    await expect(up(db)).rejects.toThrow(name);
    expect(db.alterTable).not.toHaveBeenCalled();
  });

  it("does not record a missing build as complete", async () => {
    const db = fixture([]);
    db.alterTable.mockResolvedValueOnce(undefined);
    await expect(up(db)).rejects.toThrow(name);
  });
});
