import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [
        {
          text: [
            "3xs",
            "caption",
            "description",
            "button",
            "control",
            "body",
            "part",
            "title",
            "number",
            "total",
          ],
        },
      ],
      rounded: [{ rounded: ["control", "row", "menu", "card"] }],
      shadow: [
        { shadow: ["card", "control", "drawer", "pop", "segment-thumb"] },
      ],
    },
  },
});

// tailwind-merge lets a caller's `className` override a variant's utility
// (`px-2` beats `px-4`); class names it does not know, like `werft-*`, pass through.
export function cn(...values: ClassValue[]): string {
  return twMerge(clsx(values));
}
