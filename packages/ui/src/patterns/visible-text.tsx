import type { JSX } from "react";

/**
 * Every character that is not drawn as itself: control, format, separator and
 * private-use ones, and those a font leaves out. The two that only pick how an
 * emoji looks are not among them.
 */
export const UNDRAWN =
  /(?!\ufe0e|\ufe0f)[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

// A tab and a line break show as what they are, and a zero-width joiner stays:
// emoji and some scripts are built on it.
const UNSEEN = new RegExp(`((?!\\t|\\n|\\u200d)${UNDRAWN.source})`, "u");

/**
 * Text as it is, with each character nobody could see drawn as its code
 * ("U+202E"): what is read before an answer must be what runs. The character
 * itself stays in the text, alone in its own box, so a copy is exact and
 * nothing beside it is turned around.
 */
export function VisibleText({ text }: { readonly text: string }): JSX.Element {
  if (!UNSEEN.test(text)) return <>{text}</>;
  return (
    <>
      {text.split(UNSEEN).map((part, index) =>
        // The odd ones are what the pattern caught.
        index % 2 === 0 ? (
          part
        ) : (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: parts of one fixed text.
            key={index}
            data-slot="unseen-character"
            data-code={`U+${(part.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`}
            className="mx-px inline-block rounded-[var(--werft-radius-key)] border border-current/40 px-0.5 indent-0 text-caption leading-none [unicode-bidi:isolate] before:content-[attr(data-code)]"
          >
            {part}
          </span>
        ),
      )}
    </>
  );
}
