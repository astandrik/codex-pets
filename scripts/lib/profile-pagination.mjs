import { register } from "node:module";

// Migrations and local seed scripts use the same ordering and page size as the app.
let implementation;
async function loadImplementation() {
  if (!implementation) {
    register(new URL("./related-pets-typescript-loader.mjs", import.meta.url), {
      parentURL: import.meta.url,
      data: { sourceRootUrl: new URL("../../src/", import.meta.url).href },
    });
    implementation = import("../../src/lib/pets/profile-pagination.ts");
  }
  return implementation;
}

export async function backfillProfilePagination(withSession) {
  const { rebuildProfilePagination } = await loadImplementation();
  const owners = new Set();
  await withSession(async session => {
    // Include owners who no longer have any approved pets on a replay.
    for (const sql of [
      'SELECT DISTINCT owner_id FROM codex_pets WHERE status = "approved";',
      "SELECT owner_id FROM codex_profile_pagination;",
    ]) {
      await session.streamExecuteScanQuery(sql, part => {
        if (part.resultSet?.truncated) throw new Error("Incomplete profile owner scan");
        for (const row of part.resultSet?.rows ?? []) {
          const ownerId = row.items?.[0]?.textValue;
          if (typeof ownerId !== "string") throw new Error("Missing profile owner");
          owners.add(ownerId);
        }
      });
    }
  });

  for (const ownerId of owners) {
    await withSession(async session => {
      const { id } = await session.beginTransaction({ serializableReadWrite: {} });
      if (!id) throw new Error("Profile backfill transaction unavailable");
      const tx = { txId: id };
      try {
        await rebuildProfilePagination(
          (sql, params) => session.executeQuery(sql, params, tx),
          ownerId,
        );
        await session.commitTransaction(tx);
      } catch (error) {
        await session.rollbackTransaction(tx).catch(() => undefined);
        throw error;
      }
    });
  }
}
