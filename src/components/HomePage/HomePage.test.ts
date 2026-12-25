// @vitest-environment jsdom

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
}));
const recommendationMocks = vi.hoisted(() => ({
  buildHomeRecommendationEntryPoints: vi.fn(() => ({
    styleTags: [{ tag: "anime", href: "/?tags=anime" }],
    popularPets: [{ slug: "cloud", displayName: "Cloud", href: "/pets/cloud" }],
    recentPets: [
      { slug: "kestrel", displayName: "Kestrel", href: "/pets/kestrel" },
    ],
  })),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));
vi.mock("@/components/HomePage/HomeHeroPetPicker", { spy: true });
vi.mock(
  "@/components/HomePage/recommendation-entry-points",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/HomePage/recommendation-entry-points")
      >();
    return {
      ...actual,
      buildHomeRecommendationEntryPoints:
        recommendationMocks.buildHomeRecommendationEntryPoints,
    };
  },
);

import { HomePage } from "@/components/HomePage/HomePage";
import { HomeHeroPetPicker } from "@/components/HomePage/HomeHeroPetPicker";
import type { PublicPetSummary } from "@/lib/pets/types";

describe("HomePage visible content", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => vi.restoreAllMocks());

  it("keeps long agent-only index copy out of the visual homepage", () => {
    const container = renderHomePage();

    expect(container.textContent).not.toContain("Codex Pets agent index");
  });

  it("renders a prominent link to the canonical best Codex pets guide", () => {
    const container = renderHomePage();

    const guideLink = container.querySelector(
      '.home-hero__actions a[href="/guides/best-codex-pets-for-ai-coding-agents"]',
    );

    expect(guideLink).not.toBeNull();
    expect(guideLink?.textContent?.replace(/\s+/g, " ").trim()).toBe(
      "Best Codex pets guide",
    );
  });

  it("makes generation discoverable without exposing private result links", () => {
    const container = renderHomePage();
    const firstAction = container.querySelector(".home-hero__actions a");
    expect(firstAction?.getAttribute("href")).toBe("/generate");
    expect(firstAction?.textContent).toContain("Generate a pet");
    expect(container.querySelector('a[href="/guides/ai-pet-generator"]')).not.toBeNull();
    expect(container.textContent).toContain("Experimental AI generation");
    expect(container.querySelector('a[href^="/generated/"]')).toBeNull();
    expect(renderHomePage({ showLandingContent: false }).querySelector(".home-hero__generation")).toBeNull();
  });

  it("links the hero to the catalog rendered on the same page", () => {
    const container = renderHomePage();

    expect(
      container.querySelector('.home-hero__actions a[href="/#gallery"]'),
    ).not.toBeNull();
    expect(container.querySelector("#gallery")?.textContent).toContain(
      "catalog-slot",
    );
  });

  it("renders a direct link for each community project in the initial HTML", () => {
    const container = renderHomePage();
    const links = container.querySelectorAll<HTMLAnchorElement>(
      '[aria-labelledby="community-projects"] a[href]',
    );

    expect(Array.from(links, (link) => [link.textContent, link.href])).toEqual([
      [
        "Tokeni Bar",
        "https://github.com/beez-team/tokeni-bar/blob/main/docs/COMPANION_PACKS.md#import-and-apply-an-appearance",
      ],
      ["CanvasTTY Music", "https://github.com/Alitryel/canvastty-music"],
      [
        "LaAzienda",
        "https://github.com/VincentL01/LaAzienda#character-packs",
      ],
    ]);
    for (const link of links) {
      expect(link.querySelector("img")).not.toBeNull();
      expect(link.relList.contains("nofollow")).toBe(false);
    }
  });

  it("hides repeated landing content on numbered catalog pages", () => {
    const container = renderHomePage({ showLandingContent: false });

    expect(container.querySelector(".home-hero-card")).toBeNull();
    expect(HomeHeroPetPicker).not.toHaveBeenCalled();
    expect(container.querySelector(".home-ask-ai")).toBeNull();
    expect(container.querySelector("#community-projects")).toBeNull();
    expect(container.querySelector("#gallery h1")?.textContent).toContain(
      "Codex Pets gallery",
    );
    expect(container.querySelector("#gallery")?.textContent).toContain(
      "catalog-slot",
    );
    expect(
      recommendationMocks.buildHomeRecommendationEntryPoints,
    ).not.toHaveBeenCalled();
  });

  it("renders the semantic search heading and lead", () => {
    const container = renderHomePage();

    expect(container.textContent).toContain("Find by vibe, not keywords");
    expect(container.textContent).toContain(
      "Describe a mood, style, color, character, or coding energy — semantic search will find the closest approved pets.",
    );
  });

  it("keeps recommendation links as real anchors", () => {
    const container = renderHomePage();

    const tagLink = container.querySelector(
      '.home-recommendations a[href="/?tags=anime"]',
    );
    expect(tagLink?.textContent).toBe("#anime");
    expect(
      container.querySelector('.home-recommendations a[href="/pets/cloud"]')
        ?.textContent,
    ).toBe("Cloud");
    expect(
      container.querySelector('.home-recommendations a[href="/pets/kestrel"]')
        ?.textContent,
    ).toBe("Kestrel");
  });

  it("lets the lucky picker choose pets beyond the first 12", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.999999);
    const pets = Array.from({ length: 13 }, (_, index) => createPet(index + 1));

    const container = renderHomePage({
      pets,
      totalPets: pets.length,
      catalogTotalPets: pets.length,
    });

    expect(container.querySelector(".home-hero-pet__name")?.textContent).toBe(
      "Pet 13",
    );
  });

  it("sends a bounded sample to the client while keeping the full catalog for recommendations", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.999999);
    const pets = Array.from({ length: 1_026 }, (_, index) => createPet(index + 1));
    const page = renderHomePage({ pets, totalPets: pets.length, catalogTotalPets: 3 });
    const [{ pets: choices, initialIndex, catalog }] = vi.mocked(HomeHeroPetPicker).mock.calls[0];

    expect(catalog).toEqual({
      size: pets.length,
      snapshotVersion: "gallery-snapshot",
      indexes: choices.map(choice => pets.findIndex(pet => pet.slug === choice.slug)),
    });
    expect(choices.length).toBe(12);
    expect(new Set(choices.map(pet => pet.slug)).size).toBe(12);
    expect(choices[initialIndex].slug).toBe("pet-1026");
    expect(choices[initialIndex]).not.toHaveProperty("downloadCount");
    expect(page.querySelector(".home-hero-pet__name")?.textContent).toBe("Pet 1026");
    expect(page.textContent).toContain("1026 approved pets");
    expect(recommendationMocks.buildHomeRecommendationEntryPoints).toHaveBeenCalledWith(pets);
  });

  it("keeps all choices in a small catalog and handles repeated random draws without duplicates", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const pets = Array.from({ length: 50 }, (_, index) => createPet(index + 1));
    const slugs = pets.map(pet => pet.slug);
    renderHomePage({ pets: pets.slice(0, 5) });
    renderHomePage({ pets });
    const calls = vi.mocked(HomeHeroPetPicker).mock.calls;
    expect(calls[0][0].pets.map(pet => pet.slug)).toEqual(slugs.slice(0, 5));
    expect(calls[0][0].catalog).toBeUndefined();
    const sample = calls[1][0].pets.map(pet => pet.slug);
    expect(sample.length).toBe(12);
    expect(new Set(sample).size).toBe(12);
    expect(sample).toContain("pet-1");
    expect(pets.map(pet => pet.slug)).toEqual(slugs);
  });
});

function renderHomePage(
  overrides: Partial<Parameters<typeof HomePage>[0]> = {},
): HTMLDivElement {
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(
    HomePage({
      pets: [],
      totalPets: 0,
      catalogTotalPets: 0,
      snapshotVersion: "gallery-snapshot",
      showLandingContent: true,
      catalog: "catalog-slot",
      ...overrides,
    }),
  );
  return container;
}

function createPet(index: number): PublicPetSummary {
  const slug = `pet-${index}`;

  return {
    id: slug,
    slug,
    displayName: `Pet ${index}`,
    description: `Pet ${index} description`,
    spritesheetUrl: `/api/assets/${slug}/spritesheet.webp`,
    petJsonUrl: `/api/assets/${slug}/pet.json`,
    zipUrl: `/api/pets/${slug}/download`,
    spritesheetExt: "webp",
    kind: "creature",
    tags: [],
    status: "approved",
    ownerName: null,
    ownerProfileSlug: null,
    ownerAvatarUrl: null,
    createdAt: "2026-07-01T00:00:00.000Z",
    approvedAt: "2026-07-01T00:00:00.000Z",
    likeCount: 0,
    downloadCount: 0,
    installCount: 0,
  };
}
