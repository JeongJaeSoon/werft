import type { JSX, ReactNode } from "react";

import { TOUCH_GAP } from "../foundations/touch.ts";

export type TalkHeadProps = {
  /** The agent's face, 32px. */
  readonly face: ReactNode;
  /** Whose conversation it is. */
  readonly title: ReactNode;
  /** Beside the name, such as who alone sees it. */
  readonly aside?: ReactNode;
  /** What holds the agent, over the tabs. */
  readonly notice?: ReactNode;
  /** `LinkTabs` without a line of their own: the head draws it. */
  readonly tabs?: ReactNode;
  /** At the end of the name's line, where every page has its buttons. */
  readonly actions?: ReactNode;
};

/**
 * What a conversation is headed with, where every page has it: the name at the
 * height of a page's title, the tabs on their own line under it. On a phone
 * the shell's line has the name, and only the tabs are left here.
 */
export function TalkHead({
  face,
  title,
  aside,
  notice,
  tabs,
  actions,
}: TalkHeadProps): JSX.Element {
  return (
    <header data-slot="talk-bar" className="flex min-w-0 flex-none flex-col">
      <div className="flex min-w-0 items-start justify-between gap-4 max-md:sr-only md:mb-[var(--werft-space-page-head)] md:min-h-18 md:pt-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-8 flex-none">{face}</span>
          <h1 className="m-0 min-w-0 truncate font-semibold text-title">
            <span data-page-name="">{title}</span>
          </h1>
          {aside}
        </div>
        <div
          className={`flex flex-none items-center gap-2 empty:hidden max-md:hidden ${TOUCH_GAP}`}
        >
          {actions}
        </div>
      </div>
      <div className="mb-4 flex flex-col gap-2 empty:hidden max-md:mt-4">
        {notice}
      </div>
      <div className="min-w-0 border-b max-md:-mx-4 max-md:px-4 max-md:not-has-[nav]:hidden [&>nav]:-mb-px">
        {tabs}
      </div>
    </header>
  );
}
