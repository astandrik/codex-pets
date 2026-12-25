type PickRandomHeroPetIndexOptions = {
  excludedIndexes?: readonly number[];
  random?: () => number;
};

export function sampleHeroPetIndexes(
  length: number,
  limit: number,
  random: () => number = Math.random,
): number[] {
  if (!Number.isInteger(length) || length <= 0 || !Number.isInteger(limit) || limit <= 0) return [];
  if (length <= limit) return Array.from({ length }, (_, index) => index);

  // Floyd's algorithm samples without replacement using only one draw per slot.
  const indexes = new Set<number>();
  for (let i = length - limit; i < length; i++) {
    const index = randomInt(i + 1, random);
    indexes.add(indexes.has(index) ? i : index);
  }
  return [...indexes];
}

export function pickRandomHeroPetIndex(
  length: number,
  currentIndex: number | null = null,
  options: PickRandomHeroPetIndexOptions | (() => number) = {},
): number | null {
  if (!Number.isInteger(length) || length <= 0) {
    return null;
  }

  if (length === 1) {
    return 0;
  }

  const { excludedIndexes, random } = normalizeOptions(options);
  const current =
    currentIndex !== null &&
    Number.isInteger(currentIndex) &&
    currentIndex >= 0 &&
    currentIndex < length
      ? currentIndex
      : null;

  const excluded = new Set(excludedIndexes.filter(index =>
    Number.isInteger(index) && index >= 0 && index < length
  ));
  if (current !== null) excluded.add(current);
  if (excluded.size === length) {
    excluded.clear();
    if (current !== null) excluded.add(current);
  }

  // Draw a slot among eligible pets, then skip the few excluded positions.
  let index = randomInt(length - excluded.size, random);
  for (const blocked of [...excluded].sort((a, b) => a - b)) {
    if (blocked > index) break;
    index++;
  }
  return index;
}

function normalizeOptions(
  options: PickRandomHeroPetIndexOptions | (() => number),
): Required<PickRandomHeroPetIndexOptions> {
  if (typeof options === "function") {
    return {
      excludedIndexes: [],
      random: options,
    };
  }

  return {
    excludedIndexes: options.excludedIndexes ?? [],
    random: options.random ?? Math.random,
  };
}

function randomInt(limit: number, random: () => number): number {
  const value = random();
  const normalized = Number.isFinite(value) ? value : 0;
  return Math.min(Math.max(Math.floor(normalized * limit), 0), limit - 1);
}
