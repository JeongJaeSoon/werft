import { Download, File } from "lucide-react";
import type { ComponentProps, JSX, ReactNode } from "react";

import { cn } from "../foundations/cn.ts";
import { Link } from "../primitives/link.tsx";

export interface FileCardProps extends Omit<ComponentProps<"li">, "children"> {
  readonly name: string;
  /** Under the name: its size, or how far its upload is. */
  readonly detail: ReactNode;
  /** `detail` says why it cannot be used. */
  readonly failed?: boolean;
  /** A small picture of it, in place of its extension. */
  readonly image?: string | null;
  /** The part of it that is up, 0 to 100, while it goes up. */
  readonly percent?: number | undefined;
  /** Pressing the card anywhere downloads it; `label` names the file. */
  readonly download?:
    | { readonly href: string; readonly label: string }
    | undefined;
  /** At its end, pressed on their own, such as taking it out. */
  readonly actions?: ReactNode;
}

/** The end of a name tells files apart (…12월 4주.xlsx): it is never cut. */
const TAIL = 10;

function extensionOf(name: string): string | null {
  return /[^.]\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toUpperCase() ?? null;
}

/** One file of a message, or one going into it. */
export function FileCard({
  name,
  detail,
  failed = false,
  image,
  percent,
  download,
  actions,
  className,
  ...props
}: FileCardProps): JSX.Element {
  const letters = Array.from(name);
  const cut = Math.max(0, letters.length - TAIL);
  return (
    <li
      data-slot="file-card"
      data-failed={failed || undefined}
      className={cn(
        "relative flex w-59 max-w-full items-center gap-3 overflow-hidden rounded-xl border bg-card p-1.75 text-control text-foreground leading-5",
        // The card is what is pressed, so the focus is drawn around it.
        download &&
          "has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-focus-ring has-[a:focus-visible]:outline-offset-2 hover:bg-hover",
        className,
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className="grid size-10 flex-none place-items-center overflow-hidden rounded-control bg-surface-sunken font-semibold text-3xs text-muted-foreground leading-none"
      >
        {image ? (
          <img src={image} alt="" className="size-full object-cover" />
        ) : (
          (extensionOf(name) ?? <File className="size-4" strokeWidth={1.5} />)
        )}
      </span>
      <span className="grid min-w-0 flex-1">
        <span className="flex min-w-0 whitespace-pre font-medium" title={name}>
          <span className="truncate">{letters.slice(0, cut).join("")}</span>
          <span className="flex-none">{letters.slice(cut).join("")}</span>
        </span>
        <span
          className={cn(
            "text-caption text-muted-foreground leading-4.5 tabular-nums",
            failed && "text-destructive",
          )}
        >
          {detail}
        </span>
      </span>
      {download ? (
        <Link
          href={download.href}
          download={name}
          aria-label={download.label}
          title={download.label}
          className="static! grid size-8 flex-none place-items-center text-foreground after:absolute after:inset-0 after:content-[''] focus-visible:outline-none! max-lg:before:content-none"
        >
          <Download className="size-4.5" strokeWidth={1.5} aria-hidden="true" />
        </Link>
      ) : null}
      {actions}
      {percent === undefined ? null : (
        <span
          aria-hidden="true"
          className="absolute bottom-0 left-0 h-0.5 bg-primary transition-[width] motion-reduce:transition-none"
          style={{ width: `${percent}%` }}
        />
      )}
    </li>
  );
}

/** Files side by side, on a phone one under the other. */
export function FileCards({
  className,
  ...props
}: ComponentProps<"ul">): JSX.Element {
  return (
    <ul
      data-slot="file-cards"
      className={cn(
        "m-0 flex min-w-0 max-w-full list-none flex-wrap gap-2 p-0",
        className,
      )}
      {...props}
    />
  );
}
