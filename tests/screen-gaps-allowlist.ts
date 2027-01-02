/**
 * How many gaps and margins the screens of apps/web/src still write
 * themselves, per folder, as counted when the rule came in. Each is a place
 * inside one part of a screen (an icon and its words, a row's lines) whose
 * value is on the scale; between parts the kit's own sets it. The counts only
 * shrink: .github/scripts/baseline-ratchet.ts fails a PR that raises one.
 */
export const screenGapsAllowlist: Record<string, number> = {
  components: 141,
  routes: 816,
};

/** The files that place their own column in the window, and why. */
export const ownColumns: Record<string, string> = {
  "components/auth-page.tsx": "signed out, no menu and no page frame",
  "routes/layout.tsx": "an error in place of the whole page",
  "routes/dm-assistant.tsx": "a talk's lines are as wide as its composer",
  "routes/dm-scroll.tsx": "a talk's lines are as wide as its composer",
};
