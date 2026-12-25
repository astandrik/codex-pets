import { withBasePath } from "@/lib/base-path";
import { isPublicPetPayload, type PublicPetPayload } from "@/lib/pets/api-payloads";
import {
  PET_CATALOG_RANKING_HEADER,
  PET_CATALOG_SNAPSHOT_HEADER,
} from "@/lib/pets/catalog-snapshot";
import { serializeGalleryFilters, type GalleryFilters } from "@/lib/pets/gallery-filters";
import type { PetsPaginationMetadata } from "@/lib/pets/pagination";

type PetsPageResponse = {
  total: number;
  pets: PublicPetPayload[];
  pagination: PetsPaginationMetadata;
};

// A conflict invalidates the caller's positions in the server-rendered catalog.
export async function fetchPetsPage(input: {
  filters?: GalleryFilters;
  page: number;
  pageSize: number;
  snapshotVersion: string;
  rankingVersion?: string;
  signal: AbortSignal;
}): Promise<PetsPageResponse | null> {
  const params = new URLSearchParams(input.filters && serializeGalleryFilters(input.filters));
  params.set("page", String(input.page));
  params.set("pageSize", String(input.pageSize));
  const headers: Record<string, string> = {
    Accept: "application/json",
    [PET_CATALOG_SNAPSHOT_HEADER]: input.snapshotVersion,
  };
  if (input.rankingVersion !== undefined) {
    headers[PET_CATALOG_RANKING_HEADER] = input.rankingVersion;
  }
  const response = await fetch(withBasePath(`/api/pets?${params.toString()}`), {
    headers,
    signal: input.signal,
  });
  if (response.status === 409) return null;
  if (!response.ok) {
    throw new Error(`Pet catalog request failed with ${response.status}.`);
  }

  const payload: unknown = await response.json();
  if (!isPetsPageResponse(payload, input.page)) {
    throw new Error("Pet catalog returned an invalid page.");
  }
  return payload;
}

function isPetsPageResponse(
  value: unknown,
  expectedPage: number,
): value is PetsPageResponse {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const response = value as Record<string, unknown>;
  if (!response.pagination || typeof response.pagination !== "object" || Array.isArray(response.pagination)) {
    return false;
  }
  const pagination = response.pagination as Record<string, unknown>;
  return (
    Number.isInteger(response.total) &&
    Array.isArray(response.pets) &&
    response.pets.every(isPublicPetPayload) &&
    pagination.page === expectedPage &&
    Number.isInteger(pagination.pageSize) &&
    Number.isInteger(pagination.totalItems) &&
    Number.isInteger(pagination.totalPages) &&
    typeof pagination.hasNextPage === "boolean"
  );
}
