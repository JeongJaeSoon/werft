/**
 * What stands under one another, by what it is: a screen picks the kind and
 * the kind has the gap (README, "간격"). tests/architecture.screen-gaps.test.ts
 * holds screens to it.
 */
export const STACK = {
  /** A name and its description: 4px. */
  name: "flex min-w-0 flex-col gap-1",
  /** Lines of one thing: 8px. */
  lines: "flex min-w-0 flex-col gap-2",
  /** A title or a description and what it is of: 12px. */
  titled: "flex min-w-0 flex-col gap-3",
  /** Fields of a form, blocks of a section: 16px. */
  blocks: "flex min-w-0 flex-col gap-4",
  /** Small groups of one section: 24px. */
  groups: "flex min-w-0 flex-col gap-6",
  /** Sections of a page: 32px. */
  sections: "flex min-w-0 flex-col gap-8",
} as const;
