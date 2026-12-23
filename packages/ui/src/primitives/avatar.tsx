import { cva, type VariantProps } from "class-variance-authority";
import { type ComponentProps, type JSX, useState } from "react";

import { cn } from "../foundations/cn.ts";

/** Initials on a fill, under the photo when there is one. */
export const avatarVariants = cva(
  "inline-grid flex-none select-none place-items-center font-medium tracking-[-0.02em]",
  {
    variants: {
      // The line height follows the text size class: written before it, the
      // merge in `cn` would drop it.
      size: {
        default: "size-6 text-2xs leading-5",
        lg: "size-8 text-caption leading-5",
        // Beside a 20px line over a 16px one, spanning both; pinned to the
        // first line when the text wraps past two.
        "two-line":
          "size-(--werft-size-tile-two-line) self-start text-control leading-5",
      },
      shape: {
        circle: "rounded-full",
        square: "rounded-control",
      },
      tone: {
        default: "bg-active text-muted-foreground",
        1: "bg-(color:--werft-avatar-1-bg) text-(color:--werft-avatar-1-fg)",
        2: "bg-(color:--werft-avatar-2-bg) text-(color:--werft-avatar-2-fg)",
        3: "bg-(color:--werft-avatar-3-bg) text-(color:--werft-avatar-3-fg)",
        4: "bg-(color:--werft-avatar-4-bg) text-(color:--werft-avatar-4-fg)",
      },
    },
    defaultVariants: { size: "default", shape: "circle", tone: "default" },
  },
);

export type AvatarProps = Omit<ComponentProps<"span">, "children"> &
  VariantProps<typeof avatarVariants> & {
    /** One or two letters; the name itself goes in `label` or beside it. */
    readonly initials: string;
    /**
     * The person or agent's name, for an avatar shown without its name
     * beside it. Left out, the avatar is decoration and screen readers skip
     * it, so the visible name is not read twice.
     */
    readonly label?: string | undefined;
    /** A photo's address. The initials show until it loads, or when it fails. */
    readonly photo?: string | undefined;
  };

export function Avatar({
  className,
  size,
  shape,
  tone,
  initials,
  label,
  photo,
  ...props
}: AvatarProps): JSX.Element {
  const named = label !== undefined && label !== "";
  // The address that failed, not a flag: the next photo gets its own try.
  const [failed, setFailed] = useState<string>();
  return (
    <span
      data-slot="avatar"
      className={cn(
        avatarVariants({ size, shape, tone }),
        photo && "relative",
        className,
      )}
      {...props}
      // After the rest, so a stray role or aria-* cannot undo the rule.
      {...(named
        ? {
            role: "img",
            "aria-label": label,
            "aria-labelledby": undefined,
            "aria-hidden": undefined,
          }
        : {
            role: undefined,
            "aria-label": undefined,
            "aria-labelledby": undefined,
            "aria-hidden": true,
          })}
    >
      {initials}
      {photo && photo !== failed ? (
        <img
          src={photo}
          // The name is the avatar's label or the text beside it.
          alt=""
          className="absolute inset-0 size-full rounded-[inherit] object-cover"
          onError={() => setFailed(photo)}
        />
      ) : null}
    </span>
  );
}

/** The same name gets the same colour on every screen and visit. */
export function avatarTone(key: string): 1 | 2 | 3 | 4 {
  let sum = 0;
  for (const char of key) sum += char.codePointAt(0) ?? 0;
  return ((sum % 4) + 1) as 1 | 2 | 3 | 4;
}

/**
 * Up to two letters: the first of the first two words, or the first two.
 * Words with no letter or digit (brackets, emoji) are skipped; a name with
 * none at all keeps its leading symbols rather than an empty mark.
 */
export function avatarInitials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const pick = (only: (char: string) => boolean) => {
    const kept = words
      .map((word) => [...word].filter(only))
      .filter((chars) => chars.length > 0);
    const letters =
      words.length > 1
        ? kept.slice(0, 2).map((chars) => chars[0] ?? "")
        : (kept[0] ?? []).slice(0, 2);
    return letters.join("").toUpperCase();
  };
  return pick((char) => /[\p{L}\p{N}]/u.test(char)) || pick(() => true);
}
