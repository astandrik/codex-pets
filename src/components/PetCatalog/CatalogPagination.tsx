import Link from "next/link";

import "./PetCatalog.scss";

export type PaginationItem =
  | number
  | "ellipsis-start"
  | "ellipsis-end";

export function getPaginationItems(
  totalPages: number,
  currentPage: number,
): PaginationItem[] {
  if (totalPages <= 0) return [];
  if (totalPages <= 9) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }

  const start = Math.max(2, currentPage - 2);
  const end = Math.min(totalPages - 1, currentPage + 2);
  const items: PaginationItem[] = [1];

  if (start > 2) {
    items.push("ellipsis-start");
  }
  for (let page = start; page <= end; page += 1) {
    items.push(page);
  }
  if (end < totalPages - 1) {
    items.push("ellipsis-end");
  }
  items.push(totalPages);

  return items;
}

type CatalogPaginationProps = {
  activePage: number;
  totalPages: number;
  hrefForPage: (page: number) => string;
  label?: string;
  prefetch?: boolean;
};

export function CatalogPagination({
  activePage,
  totalPages,
  hrefForPage,
  label = "Pet catalog pages",
  prefetch,
}: CatalogPaginationProps) {
  if (totalPages <= 1) return null;
  const paginationItems = getPaginationItems(totalPages, activePage);

  return (
    <nav
      className="pet-catalog__pagination"
      aria-label={label}
    >
      {activePage > 1 ? (
        <Link
          prefetch={prefetch}
          href={hrefForPage(activePage - 1)}
          rel="prev"
          className="pet-catalog__page-link pet-catalog__page-link--edge"
        >
          Previous
        </Link>
      ) : (
        <span
          aria-disabled="true"
          className="pet-catalog__page-link pet-catalog__page-link--edge pet-catalog__page-link--disabled"
        >
          Previous
        </span>
      )}
      <span className="pet-catalog__page-numbers">
        {paginationItems.map((item) =>
          typeof item === "number" ? (
            item === activePage ? (
              <span
                key={item}
                aria-current="page"
                className="pet-catalog__page-link pet-catalog__page-link--current"
              >
                {item}
              </span>
            ) : (
              <Link
                key={item}
                prefetch={prefetch}
                href={hrefForPage(item)}
                className="pet-catalog__page-link"
              >
                {item}
              </Link>
            )
          ) : (
            <span key={item} aria-hidden="true">
              …
            </span>
          ),
        )}
      </span>
      {activePage < totalPages ? (
        <Link
          prefetch={prefetch}
          href={hrefForPage(activePage + 1)}
          rel="next"
          className="pet-catalog__page-link pet-catalog__page-link--edge"
        >
          Next
        </Link>
      ) : (
        <span
          aria-disabled="true"
          className="pet-catalog__page-link pet-catalog__page-link--edge pet-catalog__page-link--disabled"
        >
          Next
        </span>
      )}
    </nav>
  );
}
