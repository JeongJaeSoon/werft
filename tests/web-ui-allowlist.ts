import type { WebUiCounts } from "./architecture.test.ts";

/**
 * UI that apps/web still draws itself, per file under apps/web/src, rule and
 * count. It only shrinks: a PR that moves a screen onto packages/ui lowers or
 * removes its entry. webUiRatchet fails a count above its entry, and
 * .github/scripts/baseline-ratchet.ts fails a PR that raises a file's total
 * over the base's, a new file's entry included, so raising a count together
 * with the entry fails too. Only a PR carrying the `baseline-grows` label may
 * raise one.
 */
export const webUiAllowlist: WebUiCounts = {
  "router.tsx": { "legacy-class": 1 },
  "routes/agents.tsx": { "legacy-class": 1 },
  "routes/layout.tsx": { "legacy-class": 1 },
  "styles.css": { "legacy-class": 33 },
};
