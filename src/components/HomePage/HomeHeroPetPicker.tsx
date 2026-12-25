"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import type { CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Shuffle } from "@gravity-ui/icons";

import { Button, Flex, Text } from "@/components/GravityUI/GravityUI";
import { InstallCommandButton } from "@/components/InstallCommand/InstallCommandButton";
import { withBasePath } from "@/lib/base-path";
import { trackGoal } from "@/lib/metrics/yandex";
import { getPetIdleStripUrl } from "@/lib/pets/asset-urls";
import { fetchPetsPage } from "@/lib/pets/catalog-page-client";
import { previewCycleDurationMs } from "@/lib/pets/preview-timing";
import { PET_SHEET, PET_STATES } from "@/lib/pets/types";
import type { PublicPetSummary } from "@/lib/pets/types";
import { pickRandomHeroPetIndex } from "@/components/HomePage/home-hero-random";

export type HomeHeroPet = Pick<
  PublicPetSummary,
  | "slug"
  | "displayName"
  | "description"
  | "kind"
  | "ownerName"
  | "ownerProfileSlug"
  | "publicAuthorEmail"
  | "spritesheetUrl"
>;

type HomeHeroPetPickerProps = {
  pets: HomeHeroPet[];
  initialIndex: number;
  catalog?: { size: number; snapshotVersion: string; indexes: number[] };
};

type StripStyle = CSSProperties & {
  "--home-hero-frame-count": number;
  "--home-hero-frame-duration": string;
  "--home-hero-strip-width": string;
};

const PREVIEW_STATE = PET_STATES[0];
const PREVIEW_FRAME_DURATION = `${previewCycleDurationMs(PREVIEW_STATE.key)}ms`;
const PREVIEW_STRIP_WIDTH = PET_SHEET.cellWidth * PREVIEW_STATE.frames;
const RECENT_HERO_PET_LIMIT = 5;
const SHUFFLE_TIMEOUT_MS = 5_000;

export function HomeHeroPetPicker({
  pets,
  initialIndex,
  catalog,
}: HomeHeroPetPickerProps) {
  const router = useRouter();
  const size = catalog?.size ?? pets.length;
  const choices = pets.map((pet, slot) => ({ pet, index: catalog?.indexes[slot] ?? slot }));
  const [shuffled, setShuffled] = useState<{ pet: HomeHeroPet; index: number } | null>(null);
  const selected = shuffled ?? choices[normalizeInitialIndex(pets.length, initialIndex)];
  const [recentIndexes, setRecentIndexes] = useState<number[]>([]);
  const request = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const pet = selected?.pet;

  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);

  if (!pet || pets.length === 0) {
    return <FallbackHeroPet />;
  }

  const idleStripUrl = getPetIdleStripUrl(pet.spritesheetUrl);
  const stripStyle: StripStyle = {
    "--home-hero-frame-count": PREVIEW_STATE.frames,
    "--home-hero-frame-duration": PREVIEW_FRAME_DURATION,
    "--home-hero-strip-width": `${PREVIEW_STRIP_WIDTH}px`,
  };

  async function handleShuffleClick() {
    if (request.current) return;
    const index = pickRandomHeroPetIndex(size, selected.index, {
      excludedIndexes: recentIndexes,
    });
    if (index === null || index === selected.index) return;

    let next = choices.find(choice => choice.index === index);
    if (!next && catalog) {
      const controller = new AbortController();
      request.current = controller;
      setLoading(true);
      const timer = setTimeout(() => controller.abort(), SHUFFLE_TIMEOUT_MS);
      try {
        const page = await fetchPetsPage({
          page: index + 1,
          pageSize: 1,
          snapshotVersion: catalog.snapshotVersion,
          signal: controller.signal,
        });
        if (request.current !== controller) return;
        if (!page) {
          router.refresh();
          return;
        }
        if (
          page.pagination.totalItems !== size || page.pagination.pageSize !== 1 ||
          page.pets.length !== 1 || page.pets[0].status !== "approved"
        ) {
          throw new Error("Unexpected lucky pet page");
        }
        next = { index, pet: page.pets[0] };
      } catch {
        if (request.current !== controller) return;
        // The server-rendered sample keeps the picker usable while offline.
        const available = choices.filter(choice =>
          choice.index !== selected.index && !recentIndexes.includes(choice.index)
        );
        next = available[pickRandomHeroPetIndex(available.length) ?? 0];
      } finally {
        clearTimeout(timer);
        if (request.current === controller) {
          request.current = null;
          setLoading(false);
        }
      }
    }
    if (!next || next.pet.slug === pet.slug) return;

    setShuffled(next);
    setRecentIndexes([selected.index, ...recentIndexes].slice(0, recentHeroPetLimit(size)));
    trackGoal("home_hero_pet_shuffle", {
      fromSlug: pet.slug,
      toSlug: next.pet.slug,
      toKind: next.pet.kind,
      surface: "home_hero",
    });
  }

  function trackViewPetClick(trigger: "image" | "title" | "button") {
    trackGoal("home_hero_pet_view_click", {
      slug: pet.slug,
      kind: pet.kind,
      surface: "home_hero",
      trigger,
    });
  }

  const petHref = withBasePath(`/pets/${pet.slug}`);

  return (
    <div className="home-hero-pet" aria-label="Random featured pet">
      <a
        href={petHref}
        className="home-hero-pet__stage-link"
        aria-label={`View details for ${pet.displayName}`}
        onClick={() => trackViewPetClick("image")}
      >
        <span className="home-hero-pet__stage" aria-hidden>
          {idleStripUrl ? (
            <span className="home-hero-pet__sprite-viewport" style={stripStyle}>
              <Image
                src={idleStripUrl}
                alt={`${pet.displayName} — animated sprite preview`}
                width={PREVIEW_STRIP_WIDTH}
                height={PET_SHEET.cellHeight}
                className="home-hero-pet__sprite-strip"
                priority
                sizes={`${PREVIEW_STRIP_WIDTH}px`}
                unoptimized
                draggable={false}
              />
            </span>
          ) : (
            <span
              className="home-hero-pet__sprite-frame"
              style={{
                backgroundImage: `url(${pet.spritesheetUrl})`,
                backgroundSize: `${PET_SHEET.columns * 100}% ${PET_SHEET.rows * 100}%`,
                backgroundPosition: "0 0",
              }}
            />
          )}
        </span>
      </a>
      <Flex direction="column" gap={2} className="home-hero-pet__meta">
        <Text variant="subheader-2" as="p" className="home-hero-pet__name">
          <a
            href={petHref}
            className="home-hero-pet__name-link"
            onClick={() => trackViewPetClick("title")}
          >
            {pet.displayName}
          </a>
        </Text>
        {pet.ownerName ? (
          <Text
            variant="caption-2"
            color="secondary"
            className="home-hero-pet__author"
          >
            By{" "}
            {pet.ownerProfileSlug ? (
              <a
                href={withBasePath(`/users/${pet.ownerProfileSlug}`)}
                className="home-hero-pet__author-link"
              >
                {pet.ownerName}
              </a>
            ) : (
              pet.ownerName
            )}
          </Text>
        ) : null}
        {pet.publicAuthorEmail ? (
          <Text variant="caption-2" color="secondary">
            <a href={`mailto:${pet.publicAuthorEmail}`}>
              {pet.publicAuthorEmail}
            </a>
          </Text>
        ) : null}
        <Text
          variant="body-2"
          color="secondary"
          className="home-hero-pet__description"
        >
          {pet.description}
        </Text>
      </Flex>
      <Flex gap={2} wrap justifyContent="center" className="home-hero-pet__actions">
        <Button
          view="action"
          size="l"
          onClick={handleShuffleClick}
          disabled={size < 2 || loading}
          loading={loading}
        >
          <Button.Icon><Shuffle width={16} height={16} /></Button.Icon>
          I&apos;m feeling lucky
        </Button>
        <InstallCommandButton key={pet.slug} slug={pet.slug} surface="card" />
        <Button
          view="outlined"
          size="m"
          href={petHref}
          onClick={() => trackViewPetClick("button")}
        >
          View pet
          <Button.Icon><ArrowRight width={16} height={16} /></Button.Icon>
        </Button>
      </Flex>
    </div>
  );
}

function normalizeInitialIndex(length: number, index: number): number {
  if (length <= 0) {
    return 0;
  }

  return Number.isInteger(index) && index >= 0 && index < length ? index : 0;
}

function recentHeroPetLimit(length: number): number {
  return Math.min(RECENT_HERO_PET_LIMIT, Math.max(length - 2, 0));
}

function FallbackHeroPet() {
  return (
    <div className="home-pet" aria-hidden>
      <span className="home-pet__shine" />
      <span className="home-pet__spark home-pet__spark_one" />
      <span className="home-pet__spark home-pet__spark_two" />
      <span className="home-pet__spark home-pet__spark_three" />
      <span className="home-pet__ear home-pet__ear_left" />
      <span className="home-pet__ear home-pet__ear_right" />
      <span className="home-pet__face">
        <span className="home-pet__eye home-pet__eye_left" />
        <span className="home-pet__eye home-pet__eye_right" />
        <span className="home-pet__cheek home-pet__cheek_left" />
        <span className="home-pet__cheek home-pet__cheek_right" />
        <span className="home-pet__mouth" />
      </span>
    </div>
  );
}
