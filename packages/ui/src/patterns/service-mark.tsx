import { type JSX, useState } from "react";

import { cn } from "../foundations/cn.ts";
import { GitHubMark, GoogleDriveMark, SlackMark } from "./brand-marks.tsx";

const BRANDS = {
  github: GitHubMark,
  slack: SlackMark,
  google_drive: GoogleDriveMark,
} as const;

/** A service whose logo is drawn here. */
export type ServiceBrand = keyof typeof BRANDS;

export type ServiceMarkProps = {
  /** What it falls back to when there is no picture. */
  readonly name: string;
  readonly brand?: ServiceBrand | undefined;
  /** The service's own icon, at an address of this console's. */
  readonly src?: string | undefined;
  /** `row` beside a list row's two lines, `cell` before a name in a table. */
  readonly size?: "row" | "cell" | undefined;
};

/**
 * Two letters for a service with no picture: the first of its first two
 * words, or the first two of its only one.
 */
export function initialsOf(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");
  const [first = "", second] = words;
  const letters =
    second === undefined
      ? Array.from(first).slice(0, 2)
      : [Array.from(first)[0] ?? "", Array.from(second)[0] ?? ""];
  return letters.join("").toUpperCase();
}

/**
 * How a service is drawn wherever it is listed: its logo, else the icon it
 * gives, else two letters of its name. The name stands beside it, so a screen
 * reader hears nothing here.
 */
export function ServiceMark({
  name,
  brand,
  src,
  size = "row",
}: ServiceMarkProps): JSX.Element {
  const [failed, setFailed] = useState<string | null>(null);
  const row = size === "row";
  const box = cn(
    "grid shrink-0 place-items-center overflow-hidden rounded-control",
    row ? "size-8" : "size-5",
  );
  const Brand = brand === undefined ? undefined : BRANDS[brand];
  if (Brand !== undefined)
    return (
      <span
        aria-hidden="true"
        data-slot="service-mark"
        data-kind="brand"
        className={cn(box, row && "border bg-card")}
      >
        <Brand className={row ? "size-5" : "size-4.5"} />
      </span>
    );
  if (src !== undefined && failed !== src)
    return (
      <span
        aria-hidden="true"
        data-slot="service-mark"
        data-kind="own"
        className={box}
      >
        <img
          src={src}
          alt=""
          className="size-full object-contain"
          onError={() => setFailed(src)}
        />
      </span>
    );
  return (
    <span
      aria-hidden="true"
      data-slot="service-mark"
      data-kind="letters"
      className={cn(
        box,
        "bg-(--werft-color-tile) font-semibold text-(--werft-color-tile-foreground) leading-none",
        row ? "text-caption" : "text-3xs",
      )}
    >
      {initialsOf(name)}
    </span>
  );
}
