import { cva, type VariantProps } from "class-variance-authority";
import { type ComponentProps, type JSX, useState } from "react";

import { cn } from "../foundations/cn.ts";

/**
 * Two letters on grey, under the photo when there is one. One grey for
 * everyone: colour is the agents' (patterns/character.tsx), so a person and an
 * agent are told apart at a glance.
 */
export const avatarVariants = cva(
  "inline-grid flex-none select-none place-items-center bg-person font-medium text-person-foreground tracking-[-0.02em]",
  {
    variants: {
      // The line height follows the text size class: written before it, the
      // merge in `cn` would drop it.
      size: {
        default: "size-6 text-3xs leading-5",
        lg: "size-8 text-caption leading-5",
        // Beside a 20px line over a 16px one, spanning both; pinned to the
        // first line when the text wraps past two.
        "two-line":
          "size-(--werft-size-tile-two-line) self-start text-control leading-5",
      },
      shape: {
        circle: "rounded-full",
        square: "rounded-sm",
      },
    },
    defaultVariants: { size: "default", shape: "circle" },
  },
);

export type AvatarProps = Omit<ComponentProps<"span">, "children"> &
  VariantProps<typeof avatarVariants> & {
    /** One or two letters; the name itself goes in `label` or beside it. */
    readonly initials: string;
    /**
     * The person's name, for an avatar shown without its name beside it. Left
     * out, the avatar is decoration and screen readers skip it, so the visible
     * name is not read twice.
     */
    readonly label?: string | undefined;
    /** A photo's address. The initials show until it loads, or when it fails. */
    readonly photo?: string | undefined;
  };

export function Avatar({
  className,
  size,
  shape,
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
        avatarVariants({ size, shape }),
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

/**
 * A person's two letters. A Korean name is written family name first and read
 * by the given name, so one of three or four syllables gives its last two.
 */
export function personInitials(name: string) {
  const whole = name.trim();
  return /^\p{Script=Hangul}{3,4}$/u.test(whole)
    ? whole.slice(-2)
    : avatarInitials(whole);
}
