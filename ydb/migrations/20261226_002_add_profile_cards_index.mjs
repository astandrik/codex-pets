import {
  AlterTableDescription,
  AlterTableSettings,
  OperationParams,
  TableIndex,
  Ydb,
} from "ydb-sdk";

const table = "codex_pets";
const name = "by_owner_approved";
const keys = ["owner_id", "status", "approved_at", "created_at"];
const cover = ["display_name", "description", "spritesheet_url", "kind", "tags_json", "public_author_email"];

export async function up({ withSession }) {
  await withSession(async (session) => {
    const readIndex = async () => {
      const description = await session.describeTable(table);
      return description.indexes.find(index => index.name === name);
    };
    let index = await readIndex();
    if (!index) {
      const change = new AlterTableDescription();
      change.addIndexes.push(new TableIndex(name)
        .withIndexColumns(...keys)
        .withDataColumns(...cover)
        .withGlobalAsync(false));
      const settings = new AlterTableSettings().withOperationParams(new OperationParams().withSyncMode());
      await session.alterTable(table, change, settings);
      index = await readIndex();
    }
    if (
      !index?.globalIndex ||
      index.status !== Ydb.Table.TableIndexDescription.Status.STATUS_READY ||
      index.indexColumns.length !== keys.length ||
      !keys.every((key, i) => index.indexColumns[i] === key) ||
      index.dataColumns?.length !== cover.length ||
      !cover.every(column => index.dataColumns.includes(column))
    ) {
      throw new Error(`Index ${table}/${name} is not ready or has an unexpected definition`);
    }
  });
}
