import { StatusCode } from "ydb-sdk";

import { backfillProfilePagination } from "../../scripts/lib/profile-pagination.mjs";

const table = "codex_profile_pagination";

export async function up({ sdk, withSession }) {
  const { Column, TableDescription, Types } = sdk;
  const columns = {
    owner_id: Types.UTF8,
    approved_count: Types.UINT64,
    page_size: Types.UINT32,
    page_starts_json: Types.UTF8,
  };
  await withSession(async session => {
    let description;
    try {
      description = await session.describeTable(table);
    } catch (error) {
      // DescribeTable on a missing path can return SchemeError with no issues.
      if (error?.constructor?.status !== StatusCode.SCHEME_ERROR) throw error;
      const schema = new TableDescription();
      for (const [name, type] of Object.entries(columns)) schema.withColumn(new Column(name, type));
      await session.createTable(table, schema.withPrimaryKey("owner_id"));
      description = await session.describeTable(table);
    }
    if (
      description.primaryKey.length !== 1 || description.primaryKey[0] !== "owner_id" ||
      !Object.entries(columns).every(([name, type]) =>
        description.columns.some(column => column.name === name && column.type?.typeId === type.typeId)
      )
    ) {
      throw new Error("Profile pagination table shape mismatch");
    }
  });
  await backfillProfilePagination(withSession);
}
