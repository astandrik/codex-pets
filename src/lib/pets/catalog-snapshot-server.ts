import { createHash } from "node:crypto";

import type { ApprovedPetsCatalogSnapshot } from "@/lib/pets/catalog-snapshot";
import { listApprovedPetsForSearch } from "@/lib/pets/repository";
import type { PublicPet } from "@/lib/pets/types";

const SNAPSHOT_TTL_MS = 60_000;

// The complete snapshot can exceed the Next.js Data Cache entry limit.
// Share one slot across the page, JSON and TOON bundles in this Node process.
const cacheKey = Symbol.for("codex-pets.approved-catalog");
type CatalogCache = {
  source: string;
  expiresAt: number;
  snapshot?: ApprovedPetsCatalogSnapshot;
  pending?: Promise<ApprovedPetsCatalogSnapshot>;
};
const runtime = globalThis as typeof globalThis & { [cacheKey]?: CatalogCache };

export async function getApprovedPetsCatalogSnapshot(): Promise<ApprovedPetsCatalogSnapshot> {
  const source = JSON.stringify([
    process.env.CODEX_PETS_DATA_SOURCE?.trim() || "ydb",
    process.env.YDB_PETS_ENDPOINT,
    process.env.YDB_PETS_DATABASE,
  ]);
  let cache = runtime[cacheKey];
  if (cache?.source !== source) {
    cache = { source, expiresAt: 0 };
    runtime[cacheKey] = cache;
  }
  if (cache.snapshot && Date.now() < cache.expiresAt) return cache.snapshot;
  if (cache.pending) return cache.pending;

  try {
    cache.pending = listApprovedPetsForSearch().then(createApprovedPetsCatalogSnapshot);
    cache.snapshot = await cache.pending;
    cache.expiresAt = Date.now() + SNAPSHOT_TTL_MS;
    return cache.snapshot;
  } finally {
    cache.pending = undefined;
  }
}

export function createApprovedPetsCatalogSnapshot(
  pets: PublicPet[],
): ApprovedPetsCatalogSnapshot {
  const version = createHash("sha256")
    .update(
      JSON.stringify(
        pets.map((pet) => ({
          slug: pet.slug,
          displayName: pet.displayName,
          description: pet.description,
          spritesheetUrl: pet.spritesheetUrl,
          petJsonUrl: pet.petJsonUrl,
          zipUrl: pet.zipUrl,
          spritesheetExt: pet.spritesheetExt,
          kind: pet.kind,
          tags: pet.tags,
          ownerName: pet.ownerName,
          ownerProfileSlug: pet.ownerProfileSlug,
          ownerAvatarUrl: pet.ownerAvatarUrl,
          publicAuthorEmail: pet.publicAuthorEmail ?? null,
          createdAt: pet.createdAt,
          approvedAt: pet.approvedAt,
        })),
      ),
    )
    .digest("base64url");

  return { pets, version };
}
