import type { JSX } from "react";

// Control characters, zero-width marks and the ones that turn the reading
// direction. A zero-width joiner stays: emoji and some scripts are built on it.
const UNSEEN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is looked for.
  /([\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff])/;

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
