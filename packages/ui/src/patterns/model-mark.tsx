import { Box } from "lucide-react";
import type { JSX } from "react";

import { cn } from "../foundations/cn.ts";
import type { BrandMarkProps } from "./brand-marks.tsx";
import { AnthropicModelMark } from "./model-makers/anthropic.tsx";
import { GoogleModelMark } from "./model-makers/google.tsx";
import { OpenaiModelMark } from "./model-makers/openai.tsx";

type Marks = Readonly<Record<string, (props: BrandMarkProps) => JSX.Element>>;

/**
 * Each maker's own mark, in its own colours. A maker that wants its mark gone
 * loses its file, its line here and its export, and its models show the box.
 * The marks say who made a model and nothing else: none belongs on the sign-in
 * or an introduction.
 */
export const MODEL_MAKER_MARKS: Marks = {
  anthropic: AnthropicModelMark,
  google: GoogleModelMark,
  openai: OpenaiModelMark,
};

/** Names only their maker gives, by the last part of the id. */
const PUBLISHED: readonly (readonly [RegExp, string])[] = [
  [/^claude-/, "anthropic"],
  [/^(?:opus|sonnet|haiku|fable)$/, "anthropic"],
  [
    /^(?:chatgpt-|gpt-(?:\d|oss-|image-|(?:audio|realtime)(?:-|$))|o\d(?:-|$))/,
    "openai",
  ],
  [/^gemini-/, "google"],
];

/** A cloud writes the maker before a dot, after an optional region. */
const CLOUD =
  /^(?:(?:us|eu|au|jp|apac|global|ca|in|us-gov)\.)?(anthropic|openai|meta|amazon|mistral|cohere|ai21|deepseek|qwen|google|nvidia|minimax|moonshotai|writer|zai)\./;

/**
 * Who made the model, not who serves it: what a gateway puts before a slash
 * says nothing. undefined for a name no maker published, so none is guessed.
 */
export function modelMakerOf(model: string): string | undefined {
  const name = model.slice(model.lastIndexOf("/") + 1);
  return (
    PUBLISHED.find(([pattern]) => pattern.test(name))?.[1] ??
    CLOUD.exec(name)?.[1]
  );
}

/**
 * Beside a model's name: its maker's mark, or a box when the name does not
 * say who made it or no mark of theirs is here.
 */
export function ModelMark({
  model,
  marks = MODEL_MAKER_MARKS,
  className,
}: {
  readonly model: string;
  readonly marks?: Marks | undefined;
  readonly className?: string | undefined;
}): JSX.Element {
  const maker = modelMakerOf(model);
  const Mark =
    maker !== undefined && Object.hasOwn(marks, maker)
      ? marks[maker]
      : undefined;
  return (
    <span
      aria-hidden="true"
      data-slot="model-mark"
      data-maker={Mark ? maker : undefined}
      className={cn(
        "inline-grid size-4 shrink-0 place-items-center",
        className,
      )}
    >
      {Mark ? (
        <Mark className="size-4" />
      ) : (
        <Box className="size-4 text-subtle-foreground" strokeWidth={1.5} />
      )}
    </span>
  );
}
