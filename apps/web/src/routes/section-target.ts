import { SECTION_TARGET } from "./agent-detail/slack/shared.ts";

/** What makes an element the section its link in the list jumps to. */
export const sectionTarget = (id: string) =>
  ({ id, tabIndex: -1, className: SECTION_TARGET }) as const;
