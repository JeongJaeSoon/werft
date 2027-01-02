import {
  type ComponentProps,
  type JSX,
  type ReactNode,
  useMemo,
  useState,
} from "react";

import { cn } from "../foundations/cn.ts";
import {
  PageHeadContext,
  PageHeader,
  type PageHeaderProps,
} from "./page-header.tsx";
import { FIT } from "./settings-fit.ts";

export type PageFrameProps = ComponentProps<"div"> & {
  /** `settings`: the page keeps to one reading column at the frame's left. */
  readonly fit?: "settings" | undefined;
  readonly children?: ReactNode;
};

/**
 * The one frame every console page sits in: 16px on every side, then from
 * 768px `--werft-space-page-top` above, `--werft-gutter` beside and
 * `--werft-space-page-bottom` below, and a column that grows to
 * `--werft-w-page` and then centres. Lists, settings, forms and details share
 * it, so the content's edges are the same on every page.
 */
export function PageFrame({
  fit,
  children,
  className,
  ...props
}: PageFrameProps): JSX.Element {
  return (
    <div
      data-slot="page-frame"
      data-fit={fit}
      className={cn(
        "flex w-full min-w-0 flex-col p-4 md:px-[var(--werft-gutter)] md:pt-[var(--werft-space-page-top)] md:pb-[var(--werft-space-page-bottom)]",
        className,
      )}
      {...props}
    >
      <div
        data-slot="page-frame-body"
        className="mx-auto flex w-full min-w-0 max-w-[var(--werft-w-page)] talk-beside:max-w-[min(var(--werft-w-page),round(down,100%_+_2rem,7.25rem)_-_2rem)] flex-1 flex-col"
      >
        {children}
      </div>
    </div>
  );
}

export type PageProps = Omit<PageHeaderProps, "className" | "placeRef"> & {
  readonly children?: ReactNode;
};

/**
 * A page's content inside the frame: its header, then its sections 32px apart.
 * `actions` takes several elements, such as a view switch before the primary
 * button. A list or a record runs to the frame's edge; a settings page keeps
 * to its column (settings-fit.ts).
 */
export function Page({ children, ...header }: PageProps): JSX.Element {
  const [aside, setAside] = useState<HTMLElement | null>(null);
  const [description, setDescription] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const places = useMemo(
    () => ({ aside, description, actions }),
    [aside, description, actions],
  );
  const refs = {
    aside: setAside,
    description: setDescription,
    actions: setActions,
  };
  return (
    <PageHeadContext.Provider value={places}>
      <div data-slot="page" className={cn("flex flex-col", FIT)}>
        <PageHeader {...header} placeRef={(at) => refs[at]} />
        <div
          data-slot="page-body"
          className="flex flex-col gap-[var(--werft-space-section)] [--werft-stack-gap:var(--werft-space-section)]"
        >
          {children}
        </div>
      </div>
    </PageHeadContext.Provider>
  );
}
