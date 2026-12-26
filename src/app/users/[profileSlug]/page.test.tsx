// @vitest-environment jsdom

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const authMocks = vi.hoisted(() => ({
  getPublicUserProfileBySlug: vi.fn(),
}));
const petsMocks = vi.hoisted(() => ({
  getApprovedPetPageForOwner: vi.fn(),
}));

vi.mock("@/components/PetCard/PetCard", () => ({
  PetCard: ({ pet }: { pet: { slug: string } }) => <article>{pet.slug}</article>,
}));
vi.mock("@/lib/auth/repository", () => authMocks);
vi.mock("@/lib/pets/repository", () => petsMocks);
vi.mock("next/navigation", () => ({
  permanentRedirect: (path: string) => { throw new Error(`REDIRECT ${path}`); },
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

const PROFILE = {
  userId: "user-1",
  displayName: "Test User",
  profileSlug: "tester",
  bio: "Builds pets.",
  websiteUrl: "https://example.com",
  githubUrl: "https://github.com/tester",
  linkedinUrl: "https://www.linkedin.com/in/tester",
  avatarUrl: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const EXTERNAL_PROFILE_URLS = [
  PROFILE.websiteUrl,
  PROFILE.githubUrl,
  PROFILE.linkedinUrl,
];

describe("/users/[profileSlug]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    authMocks.getPublicUserProfileBySlug.mockResolvedValue(PROFILE);
    petsMocks.getApprovedPetPageForOwner.mockResolvedValue({ pets: [], total: 0 });
  });

  async function renderUserPage(searchParams: Record<string, string> = {}) {
    const { default: UserPage } = await import(
      "@/app/users/[profileSlug]/page"
    );
    const markup = renderToStaticMarkup(
      await UserPage({
        params: Promise.resolve({ profileSlug: "tester" }),
        searchParams: Promise.resolve(searchParams),
      }),
    );
    const container = document.createElement("div");
    container.innerHTML = markup;
    return container;
  }

  it("qualifies user-provided external links as nofollow ugc", async () => {
    const container = await renderUserPage();

    for (const href of EXTERNAL_PROFILE_URLS) {
      const anchor = container.querySelector(`a[href="${href}"]`);

      expect(anchor, href).not.toBeNull();
      expect(anchor?.getAttribute("rel")).toBe("nofollow ugc noreferrer");
    }
  }, 20_000);

  it("does not nofollow the internal gallery link", async () => {
    const container = await renderUserPage();

    const galleryLink = container.querySelector('a[href="/"]');

    expect(galleryLink).not.toBeNull();
    expect(galleryLink?.getAttribute("rel") ?? "").not.toContain("nofollow");
  }, 20_000);

  it("uses the full approved count and profile links beyond the previous 200-pet limit", async () => {
    petsMocks.getApprovedPetPageForOwner.mockResolvedValue({
      total: 217, pets: [{ slug: "last" }],
    });
    const page = await renderUserPage({ page: "10" });
    expect(petsMocks.getApprovedPetPageForOwner).toHaveBeenCalledWith(PROFILE, 10);
    expect(page.querySelector(".user-profile__stat strong")?.textContent).toBe("217");
    expect(page.querySelector(".section-heading__badge")?.textContent).toBe("217 approved pets");
    expect(page.querySelectorAll("article")).toHaveLength(1);
    expect(page.querySelector('nav [aria-current="page"]')?.textContent).toBe("10");
    expect(page.querySelector('a[rel="prev"]')?.getAttribute("href")).toBe("/users/tester?page=9");
    expect(page.querySelector('a[rel="next"]')).toBeNull();
    expect(page.querySelector('nav a[href="/users/tester"]')).not.toBeNull();
  });

  it("links to the next page and keeps the first page canonical", async () => {
    petsMocks.getApprovedPetPageForOwner.mockResolvedValue({
      total: 25, pets: Array.from({length: 24}, (_, i) => ({slug: String(i)})),
    });
    const page = await renderUserPage();
    expect(page.querySelectorAll("article")).toHaveLength(24);
    expect(page.querySelector('a[rel="next"]')?.getAttribute("href")).toBe("/users/tester?page=2");
    expect(page.querySelector('a[rel="prev"]')).toBeNull();
    await expect(renderUserPage({page: "1", ref: "link"})).rejects.toThrow("REDIRECT /users/tester?ref=link");
  });

  it("provides page-specific metadata and preserves the profile identity", async () => {
    const {generateMetadata} = await import("@/app/users/[profileSlug]/page");
    const metadata = await generateMetadata({
      params: Promise.resolve({profileSlug: "tester"}), searchParams: Promise.resolve({page:"2"}),
    });
    expect(metadata.alternates?.canonical).toBe("/users/tester?page=2");
    expect(metadata.openGraph?.url).toBe("/users/tester?page=2");
    expect(metadata.title).toContain("2");
  });

  it("keeps an empty first page, rejects missing pages and hides the pager", async () => {
    const page = await renderUserPage();
    expect(page.textContent).toContain("No approved pets yet");
    expect(page.querySelector("nav")).toBeNull();
    await expect(renderUserPage({page:"2"})).rejects.toThrow("NEXT_NOT_FOUND");
    petsMocks.getApprovedPetPageForOwner.mockClear();
    for (const value of ["0", "-1", "1.5", "bad", String(Number.MAX_SAFE_INTEGER)]) {
      await expect(renderUserPage({page:value})).rejects.toThrow("NEXT_NOT_FOUND");
    }
    expect(petsMocks.getApprovedPetPageForOwner).not.toHaveBeenCalled();
  });
});
