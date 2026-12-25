/**
 * What a release may hold of each core bundle entry, in gzip bytes. A pull
 * request may grow an entry by 512 bytes over the main it lands on
 * (bundle-budget.test.ts), so many small changes can add up past what any one
 * of them shows. The release gate runs .github/scripts/bundle-size.ts to hold
 * the sum to these.
 *
 * Measured on Bun 1.4.5, the packageManager pin. Another Bun gzips about a
 * third larger, so do not move these for a different Bun. A change that lifts
 * one takes it to the entry's size plus a small margin, and the pull request
 * says by how much the entry went over.
 */
export const TOTAL_BYTES: Record<string, number> = {
  ".": 4608,
  // v0.6.19 grew the response schemas and their descriptions: 118,531 bytes,
  // 2,307 over 113.5 KiB. To come down once the request schemas move out.
  "./schemas": 116 * 1024 + 512,
  "./forms": 105 * 1024 + 512,
};

/** The entries above their total; an entry with no total counts from zero. */
export const overTotal = (
  now: Record<string, number>,
  total: Record<string, number> = TOTAL_BYTES,
) =>
  Object.entries(now)
    .filter(([entry, bytes]) => bytes > (total[entry] ?? 0))
    .map(([entry]) => entry);
