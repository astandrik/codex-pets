// @vitest-environment jsdom

import { renderToStaticMarkup } from "react-dom/server";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { trackGoal } from "@/lib/metrics/yandex";
import { PET_CATALOG_SNAPSHOT_HEADER } from "@/lib/pets/catalog-snapshot";
import {
  HomeHeroPetPicker,
  type HomeHeroPet,
} from "@/components/HomePage/HomeHeroPetPicker";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

vi.mock("next/image", () => ({
  default: ({
    alt,
    src,
    width,
    height,
    className,
    draggable,
  }: React.ImgHTMLAttributes<HTMLImageElement>) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt ?? ""}
      width={width}
      height={height}
      className={className}
      draggable={draggable}
    />
  ),
}));
vi.mock("@/lib/metrics/yandex", () => ({
  trackGoal: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

describe("HomeHeroPetPicker install command", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const writeText = vi.fn().mockResolvedValue(undefined);
  const pets: HomeHeroPet[] = ["ravensteel", "silver-wink"].map((slug) => ({
    slug,
    displayName: slug,
    description: "A coding companion.",
    kind: "creature",
    ownerName: null,
    ownerProfileSlug: null,
    publicAuthorEmail: null,
    spritesheetUrl: `/api/assets/${slug}/spritesheet.webp`,
  }));

  beforeEach(() => {
    vi.useFakeTimers();
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  const catalog = { size: 2_105, snapshotVersion: "snapshot", indexes: [10, 23] };

  function renderLargePicker() {
    act(() => root.render(<HomeHeroPetPicker pets={pets} initialIndex={0} catalog={catalog} />));
    return [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find(button => button.textContent?.includes("I'm feeling lucky"))!;
  }

  function pageResponse(page: number, status = "approved") {
    const slug = `remote-${page}`;
    return Response.json({
      total: 1,
      pets: [{
        ...pets[0], id: slug, slug, displayName: slug, status,
        ownerName: "Current owner", ownerProfileSlug: "current", ownerProfileUrl: "/users/current",
        petJsonUrl: "/pet.json", zipUrl: "/pet.zip", spritesheetExt: "webp", tags: [],
        createdAt: "2026-01-01", approvedAt: "2026-01-02", downloadCount: 1, installCount: 2, likeCount: 3,
      }],
      pagination: { page, pageSize: 1, totalItems: catalog.size, totalPages: catalog.size, hasNextPage: page < catalog.size },
    });
  }

  it("keeps the initial pet and catalog position through filter changes until the snapshot changes", async () => {
    const fetchPage = vi.fn(async () => pageResponse(25));
    vi.stubGlobal("fetch", fetchPage);
    vi.spyOn(Math, "random").mockReturnValue(23.5 / (catalog.size - 1));
    const title = () => container.querySelector(".home-hero-pet__name-link")?.textContent;
    const render = (sample: HomeHeroPet[], indexes: number[], initialIndex: number, version: string) => {
      act(() => root.render(
        <HomeHeroPetPicker
          key={version}
          pets={sample}
          initialIndex={initialIndex}
          catalog={{ ...catalog, indexes, snapshotVersion: version }}
        />,
      ));
    };

    render(pets, [10, 23], 1, "same");
    const replacement = { ...pets[1], slug: "new-sample", displayName: "New sample" };
    render([replacement, pets[0]], [80, 10], 0, "same");
    expect(title()).toBe("silver-wink");
    expect(fetchPage).not.toHaveBeenCalled();
    expect(trackGoal).not.toHaveBeenCalled();

    // Excluding the original index 23 maps slot 23 to index 24 (page 25).
    const shuffle = [...container.querySelectorAll("button")]
      .find(button => button.textContent?.includes("I'm feeling lucky"));
    await act(async () => shuffle!.click());
    expect(fetchPage).toHaveBeenCalledWith("/api/pets?page=25&pageSize=1", expect.anything());
    expect(title()).toBe("remote-25");
    render(pets, [10, 23], 0, "same");
    expect(title()).toBe("remote-25");
    render([replacement, pets[0]], [12, 8], 0, "next");
    expect(title()).toBe("New sample");
    expect(trackGoal).toHaveBeenCalledTimes(1);
  });

  it("can draw outside the initial sample on every click, excluding the current and recent catalog positions", async () => {
    const fetchPage = vi.fn(async (url: string) => pageResponse(Number(new URL(url, "https://example.test").searchParams.get("page"))));
    vi.stubGlobal("fetch", fetchPage);
    vi.spyOn(Math, "random").mockReturnValue(0.999999);
    const shuffle = renderLargePicker();
    expect(fetchPage).not.toHaveBeenCalled();

    for (let page = 2_105; page >= 2_099; page--) {
      await act(async () => shuffle.click());
      expect(fetchPage).toHaveBeenLastCalledWith(`/api/pets?page=${page}&pageSize=1`, expect.objectContaining({
        headers: expect.objectContaining({ [PET_CATALOG_SNAPSHOT_HEADER]: "snapshot" }),
      }));
      expect(container.querySelector(".home-hero-pet__name-link")?.getAttribute("href")).toBe(`/pets/remote-${page}`);
      expect(container.querySelector(".home-hero-pet__author-link")?.getAttribute("href")).toBe("/users/current");
      expect(container.querySelector(`button[aria-label="Copy install command for remote-${page}"]`)).not.toBeNull();
    }
    expect(trackGoal).toHaveBeenCalledTimes(7);
    expect(trackGoal).toHaveBeenLastCalledWith("home_hero_pet_shuffle", expect.objectContaining({
      fromSlug: "remote-2100", toSlug: "remote-2099",
    }));
    await act(async () => shuffle.click());
    expect(container.querySelector(".home-hero-pet__name-link")?.textContent).toBe("remote-2105");
  });

  it("blocks overlapping shuffles and refreshes a stale snapshot without mixing catalogs", async () => {
    const request = Promise.withResolvers<Response>();
    const fetchPage = vi.fn(() => request.promise);
    vi.stubGlobal("fetch", fetchPage);
    vi.spyOn(Math, "random").mockReturnValue(0);
    const shuffle = renderLargePicker();
    act(() => { shuffle.click(); shuffle.click(); });
    expect(shuffle.disabled).toBe(true);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    await act(async () => request.resolve(new Response(null, { status: 409 })));
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(trackGoal).not.toHaveBeenCalled();
    expect(container.querySelector(".home-hero-pet__name-link")?.textContent).toBe("ravensteel");
    expect(shuffle.disabled).toBe(false);
  });

  it("uses the preloaded pet without a request when its catalog position is drawn", async () => {
    const fetchPage = vi.fn();
    vi.stubGlobal("fetch", fetchPage);
    vi.spyOn(Math, "random").mockReturnValue(22.5 / (catalog.size - 1));
    const shuffle = renderLargePicker();
    await act(async () => shuffle.click());
    expect(container.querySelector(".home-hero-pet__name-link")?.textContent).toBe("silver-wink");
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("falls back on timeout and drops a pending response when the picker unmounts", async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", vi.fn((_: string, { signal }: { signal: AbortSignal }) =>
      new Promise((_, reject) => {
        signals.push(signal);
        signal.addEventListener("abort", () => reject(signal.reason));
      })
    ));
    vi.spyOn(Math, "random").mockReturnValue(0);
    const shuffle = renderLargePicker();
    act(() => shuffle.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(signals[0].aborted).toBe(true);
    expect(shuffle.disabled).toBe(false);
    expect(container.querySelector(".home-hero-pet__name-link")?.textContent).toBe("silver-wink");
    act(() => shuffle.click());
    await act(async () => root.render(null));
    expect(signals[1].aborted).toBe(true);
    expect(trackGoal).toHaveBeenCalledTimes(1);
  });

  it.each(["offline", "pending", "wrong-page"] as const)("uses an approved local alternative on %s and retries on the next click", async scenario => {
    const fetchPage = vi.fn(async () => pageResponse(1));
    if (scenario === "offline") fetchPage.mockRejectedValueOnce(new Error("offline"));
    if (scenario === "pending") fetchPage.mockResolvedValueOnce(pageResponse(1, "pending"));
    if (scenario === "wrong-page") fetchPage.mockResolvedValueOnce(pageResponse(2));
    vi.stubGlobal("fetch", fetchPage);
    vi.spyOn(Math, "random").mockReturnValue(0);
    const shuffle = renderLargePicker();
    await act(async () => shuffle.click());
    expect(container.querySelector(".home-hero-pet__name-link")?.textContent).toBe("silver-wink");
    await act(async () => shuffle.click());
    expect(container.querySelector(".home-hero-pet__name-link")?.textContent).toBe("remote-1");
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it("copies the selected pet's full command and updates it after shuffling", async () => {
    act(() => root.render(<HomeHeroPetPicker pets={pets} initialIndex={0} />));

    const copy = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Copy install command for ravensteel"]',
    );
    expect(copy).not.toBeNull();
    await act(async () => copy!.click());
    expect(writeText).toHaveBeenLastCalledWith(
      "npx @astandrik/codex-pets install ravensteel",
    );
    expect(copy!.textContent).toContain("Copied");
    expect(
      container.querySelector(".home-hero-pet__actions a")?.getAttribute("href"),
    ).toBe("/pets/ravensteel");

    const shuffle = [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.includes("I'm feeling lucky"));
    act(() => shuffle!.click());

    const nextCopy = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Copy install command for silver-wink"]',
    );
    expect(nextCopy).not.toBeNull();
    expect(nextCopy!.textContent).toContain("Copy");
    expect(nextCopy!.textContent).not.toContain("Copied");
    expect(writeText).toHaveBeenCalledTimes(1);
    await act(async () => nextCopy!.click());
    expect(writeText).toHaveBeenLastCalledWith(
      "npx @astandrik/codex-pets install silver-wink",
    );
    expect(
      container.querySelector(".home-hero-pet__actions a")?.getAttribute("href"),
    ).toBe("/pets/silver-wink");
  });

  it("keeps copying available for a single pet and hides it for the empty fallback", async () => {
    act(() => root.render(
      <HomeHeroPetPicker pets={pets.slice(0, 1)} initialIndex={0} />,
    ));
    const shuffle = [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.includes("I'm feeling lucky"));
    expect(shuffle?.disabled).toBe(true);
    const copy = container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Copy install command"]',
    );
    expect(copy?.disabled).toBe(false);
    await act(async () => copy!.click());
    expect(writeText).toHaveBeenCalledWith(
      "npx @astandrik/codex-pets install ravensteel",
    );

    act(() => root.render(<HomeHeroPetPicker pets={[]} initialIndex={0} />));
    expect(container.querySelector('button[aria-label^="Copy install command"]')).toBeNull();
  });
});
describe("HomeHeroPetPicker public author email", () => {
  it("renders the approved public address as a mailto link", () => {
    const markup = renderToStaticMarkup(
      <HomeHeroPetPicker
        initialIndex={0}
        pets={[
          {
            slug: "boba",
            displayName: "Boba",
            description: "Round coding companion.",
            kind: "creature",
            ownerName: "Creator",
            ownerProfileSlug: null,
            publicAuthorEmail: "creator+public@example.com",
            spritesheetUrl: "/api/assets/a/spritesheet.webp",
          },
        ]}
      />,
    );
    const container = document.createElement("div");
    container.innerHTML = markup;

    expect(
      container.querySelector('a[href="mailto:creator+public@example.com"]')
        ?.textContent,
    ).toBe("creator+public@example.com");
    expect(container.querySelector<HTMLElement>(".home-hero-pet__sprite-viewport")?.style.getPropertyValue("--home-hero-frame-duration")).toBe("6600ms");
  });
});
