import {
  AlterTableDescription,
  AlterTableSettings,
  OperationParams,
  TableIndex,
  Ydb,
} from "ydb-sdk";

const indexes = [
  ["codex_pet_approval_preparations", "by_status_attempt", ["status", "next_attempt_at", "created_at"]],
  ["codex_pet_approval_preparations", "by_pet_created", ["pet_id", "created_at"]],
  ["codex_pets", "by_id", ["id"]],
  ["codex_pets", "by_owner_created", ["owner_id", "created_at"]],
];

function checkIndex(index, table, name, keys) {
  if (
    !index?.globalIndex ||
    index.status !== Ydb.Table.TableIndexDescription.Status.STATUS_READY ||
    index.indexColumns.length !== keys.length ||
    !keys.every((key, i) => index.indexColumns[i] === key) ||
    index.dataColumns?.length
  ) {
    throw new Error(`Index ${table}/${name} is not ready or has an unexpected definition`);
  }
}

export async function up({ withSession }) {
  for (const [table, name, keys] of indexes) {
    await withSession(async (session) => {
      const readIndex = async () => {
        const description = await session.describeTable(table);
        return description.indexes.find(index => index.name === name);
      };

      let index = await readIndex();
      if (!index) {
        const change = new AlterTableDescription();
        change.addIndexes.push(new TableIndex(name).withIndexColumns(...keys).withGlobalAsync(false));
        // Wait for the build before adding another index or recording the migration.
        const settings = new AlterTableSettings().withOperationParams(new OperationParams().withSyncMode());
        await session.alterTable(table, change, settings);
        index = await readIndex();
      }
      checkIndex(index, table, name, keys);
    });
  }
}
