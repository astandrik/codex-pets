import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";
import * as sdk from "ydb-sdk";

const { up } = await import(
  new URL("./20261226_003_add_profile_pagination.mjs", import.meta.url).href
);

function fixture() {
  let schema: sdk.TableDescription | undefined;
  const session = {
    describeTable: vi.fn(async () => {
      if (!schema) {
        throw new class extends Error {
          static status = sdk.StatusCode.SCHEME_ERROR;
        }();
      }
      return { columns: schema.columns, primaryKey: ["owner_id"] };
    }),
    createTable: vi.fn(async (_name: string, value: sdk.TableDescription) => { schema = value; }),
    streamExecuteScanQuery: vi.fn(async (sql: string, consume: (result: unknown) => void) => {
      const owner = sql.includes("DISTINCT") ? "author" : "former";
      consume({ resultSet: { rows: [{ items: [{ textValue: owner }] }] } });
    }),
    beginTransaction: vi.fn(async () => ({ id: "refresh" })),
    executeQuery: vi.fn(async (sql: string, args: Record<string, sdk.Ydb.ITypedValue>, tx: { txId: string }) => {
      expect(tx.txId).toBe("refresh");
      if (sql.includes("UPSERT INTO")) return { resultSets: [] };
      return { resultSets: [{ rows: args.$owner_id.value?.textValue === "former" ? [] : [
        { items: ["approved", "created", "slug"].map(textValue => ({ textValue })) },
      ] }] };
    }),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(async () => undefined),
  };
  return { session, deps: { sdk, withSession: (fn: (value: typeof session) => unknown) => fn(session) } };
}

describe("profile pagination migration", () => {
  it("creates the canonical table once and refreshes current and former owners on replay", async () => {
    const { session, deps } = fixture();
    await up(deps);
    await up(deps);
    expect(session.createTable).toHaveBeenCalledOnce();
    const [name, definition] = session.createTable.mock.calls[0];
    expect(name).toBe("codex_profile_pagination");
    expect(definition.primaryKey).toEqual(["owner_id"]);
    const schema = readFileSync(new URL("../schema.yql", import.meta.url), "utf8");
    const table = schema.split(`CREATE TABLE ${name} (`)[1].split(");")[0];
    expect(table).toContain("PRIMARY KEY (owner_id)");
    for (const column of definition.columns) expect(table).toContain(`${column.name} `);
    expect(session.commitTransaction).toHaveBeenCalledTimes(4);
    expect(session.executeQuery).toHaveBeenCalledWith(
      expect.stringContaining("UPSERT INTO codex_profile_pagination"),
      expect.objectContaining({ $owner_id: sdk.TypedValues.utf8("former"), $approved_count: sdk.TypedValues.uint64(0) }),
      { txId: "refresh" },
    );
  });

  it("stops before the backfill on schema drift", async () => {
    const { session, deps } = fixture();
    session.describeTable.mockResolvedValueOnce({ columns: [], primaryKey: ["slug"] });
    await expect(up(deps)).rejects.toThrow("shape mismatch");
    expect(session.createTable).not.toHaveBeenCalled();
    expect(session.streamExecuteScanQuery).not.toHaveBeenCalled();
  });

  it("does not commit a partial owner's data", async () => {
    const { session, deps } = fixture();
    session.executeQuery.mockRejectedValueOnce(new Error("unavailable"));
    await expect(up(deps)).rejects.toThrow("unavailable");
    expect(session.rollbackTransaction).toHaveBeenCalledWith({ txId: "refresh" });
    expect(session.commitTransaction).not.toHaveBeenCalled();
  });
});
