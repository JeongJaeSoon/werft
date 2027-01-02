import type { Outcome } from "../components/outcome.tsx";
import type { Translate } from "../i18n/i18n.tsx";

/** What the page of a skill repository says, and whether a removal said it. */
export type Said = {
  readonly outcome: Outcome;
  readonly removal: boolean;
  /** The answer that said a removal, by the page's count of answers. */
  readonly answer?: number;
  /** A call the removal refused, not the removal itself. */
  readonly refused?: boolean;
  /** Shown while the page read the repository removed. */
  readonly shown?: boolean;
  /** Its write has read the page again since. */
  readonly settled?: boolean;
  /** A call refused by this page's own removal, said beside it. */
  readonly also?: Outcome;
  /** A removal of this page's that failed. */
  readonly failedRemoval?: boolean;
  /** The generation the call that said it left the repository at. */
  readonly upTo?: number | undefined;
  /** A refusal as removed: the generation its removal reached, at least. */
  readonly removedUpTo?: number | undefined;
};

/**
 * What a removal said, once a later read finds the repository back: over,
 * but a call it refused that the page never showed still says why, as what
 * became of the call and not as what the page shows now.
 */
export const removalOver = (
  now: Said,
  read: number | undefined,
  t: Translate,
): Said | null =>
  now.refused && !now.shown
    ? {
        outcome: {
          kind: "error",
          text: t("skills.repos.refused.repository_was_removed"),
        },
        removal: false,
        refused: true,
        // For the registration read back, not for whatever follows it.
        upTo: read,
      }
    : null;
