import { createHash } from "node:crypto";
import { normalizeSessionTitle, sessionTitleSchema } from "@werft-ai/contracts";
import {
  type CheckedForWorkspace,
  checkedByWerft,
  fillHidden,
  type MarkedText,
  markHidden,
  partsAroundHidden,
  SecretFilterError,
  withheldTextFor,
} from "@werft-ai/system";
import { SessionServiceError } from "../access-control/index.ts";
import { badRequest } from "./routine-times.ts";

// A routine keeps its name and its instructions as they were written, and its
// runs are asked the instructions so. Whoever did not write the one or the
// other reads it with what the masking rules find hidden, and what they save
// keeps the hidden parts as they were.

const FIELDS = ["name", "instructions"] as const;
export type WordsField = (typeof FIELDS)[number];
type Words = Record<WordsField, string>;
/** Of each, whether every part of it is the reader's own. */
export type OwnWords = Record<WordsField, boolean>;

/** What a save says beside the words, of the parts hidden in what was read. */
export type HiddenPartsSent = {
  hidden_digest?: string | undefined;
  drop_hidden?: boolean | undefined;
};

/** A routine's words as one person reads them. */
export type WordsShown = Words & {
  /** Names what was shown where a part of it is hidden; sent with a save. */
  hidden_digest?: string;
};

/** What a save keeps of one of them. */
export type WordsKept = {
  text: string;
  /** It holds a part that is hidden from whoever saves it. */
  hides: boolean;
  /** A hidden part was written over. */
  over: boolean;
};

const digestOf = ({ name, instructions }: Words) =>
  createHash("sha256")
    .update(JSON.stringify([name, instructions]))
    .digest("hex");

const readAgain = () =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    "What is hidden in the routine's words is not what you read: read the routine again",
    undefined,
    { reason_code: "routine_changed" },
  );

const notTold = () =>
  new SessionServiceError(
    "BACKEND_UNAVAILABLE",
    "What is hidden in the routine's words could not be told, retry later",
    { afterSeconds: 1 },
  );

/**
 * The name as it is saved. Of one with hidden parts only the words around them
 * are measured, so that no refusal tells how long a part is.
 */
function savedName(sent: string, filled: string, hides: boolean): string {
  const measured = hides ? partsAroundHidden(sent).join("") : filled;
  if (
    !(hides && normalizeSessionTitle(measured) === "") &&
    !sessionTitleSchema.safeParse(measured).success
  ) {
    throw badRequest("name_too_long", "The routine's name is too long");
  }
  return normalizeSessionTitle(filled);
}

/** `checked`: by the rules of the workspace the routine is of. */
export function hiddenWords(checked: CheckedForWorkspace = checkedByWerft) {
  /** Null where the text could not be checked. */
  const byRules = async <T>(
    workspaceId: string,
    read: () => T,
  ): Promise<T | null> => {
    try {
      return await checked({ workspaceId }, read);
    } catch (error) {
      if (error instanceof SecretFilterError) return null;
      throw error;
    }
  };
  const marked = (workspaceId: string, text: string) =>
    byRules(workspaceId, () => markHidden(text));
  const filledFrom = (
    workspaceId: string,
    field: WordsField,
    written: string,
    text: string,
    { parts }: MarkedText,
  ) =>
    byRules(workspaceId, () =>
      // A name is told hidden or not as it will stand, on one line.
      field === "name"
        ? fillHidden(
            normalizeSessionTitle(written),
            text,
            parts.map((part) => ({
              ...part,
              mark: normalizeSessionTitle(part.mark),
            })),
          )
        : fillHidden(written, text, parts),
    );
  const readBy = async (
    workspaceId: string,
    words: Words,
    own: OwnWords,
  ): Promise<Record<WordsField, MarkedText | null>> => {
    const read = (field: WordsField) =>
      own[field]
        ? { shown: words[field], parts: [] }
        : marked(workspaceId, words[field]);
    const [name, instructions] = await Promise.all([
      read("name"),
      read("instructions"),
    ]);
    return { name, instructions };
  };
  const digestFor = ({
    name,
    instructions,
  }: Record<WordsField, MarkedText>): string | undefined =>
    name.parts.length + instructions.parts.length === 0
      ? undefined
      : digestOf({ name: name.shown, instructions: instructions.shown });

  return {
    async shown(
      workspaceId: string,
      words: Words,
      own: OwnWords,
    ): Promise<WordsShown> {
      const { name, instructions } = await readBy(workspaceId, words, own);
      const digest = name && instructions && digestFor({ name, instructions });
      return {
        name: name?.shown ?? withheldTextFor(words.name),
        instructions:
          instructions?.shown ?? withheldTextFor(words.instructions),
        ...(digest && { hidden_digest: digest }),
      };
    },

    /**
     * What to keep of what a person sent for `words`. One who was shown them
     * with parts hidden sends their marks back, and the parts return to where
     * those are. Refused, with nothing said of the parts: marks of another
     * reading, a part that the words now around it would leave to be seen, and
     * one that is gone, unless `drop_hidden` says it is to go.
     */
    async kept<Name extends string | undefined>(
      workspaceId: string,
      words: Words,
      own: OwnWords,
      sent: { name?: Name; instructions: string } & HiddenPartsSent,
      /** Told of the fields whose hidden parts would be seen, before the refusal. */
      uncovered: (fields: WordsField[]) => Promise<void>,
    ): Promise<{
      name: Name extends string ? WordsKept : WordsKept | undefined;
      instructions: WordsKept;
    }> {
      const { name, instructions } = await readBy(workspaceId, words, own);
      if (name === null || instructions === null) throw notTold();
      const read = { name, instructions };
      const saved = FIELDS.flatMap((field) => {
        const text = sent[field];
        return text === undefined ? [] : [{ field, text, ...read[field] }];
      });
      if (
        sent.hidden_digest === undefined
          ? saved.some(({ parts }) => parts.length > 0)
          : sent.hidden_digest !== digestFor(read)
      ) {
        throw readAgain();
      }
      const filled = await Promise.all(
        saved.map(async (one) => {
          const { field, text } = one;
          const back = own[field]
            ? { text, lost: [], unknown: false, bare: [] }
            : await filledFrom(workspaceId, field, text, words[field], one);
          if (back === null) throw notTold();
          return { ...one, sent: text, back };
        }),
      );
      if (filled.some(({ back }) => back.unknown)) {
        throw badRequest(
          "hidden_part_unknown",
          "The routine's words hold a mark of a hidden part that is not one of theirs: take it out, or read the routine again",
        );
      }
      const bare = filled.filter(({ back }) => back.bare.length > 0);
      if (bare.length > 0) {
        await uncovered(bare.map(({ field }) => field));
        throw badRequest(
          "hidden_part_uncovered",
          "With the words now around it, a hidden part of the routine's words would no longer be hidden: leave the words beside its mark as they were, or take the mark out",
        ).withDetails({
          uncovered: [...new Set(bare.flatMap(({ back }) => back.bare))],
        });
      }
      const lost = [...new Set(filled.flatMap(({ back }) => back.lost))];
      if (lost.length > 0 && sent.drop_hidden !== true) {
        throw badRequest(
          "hidden_part_missing",
          "A hidden part of the routine's words is not in what you sent: put its mark back, or send `drop_hidden` to save without it",
        ).withDetails({ missing: lost });
      }
      return Object.fromEntries(
        filled.map(({ field, sent, parts, back }) => {
          const hides = back.lost.length < parts.length;
          return [
            field,
            {
              text:
                field === "name"
                  ? savedName(sent, back.text, hides)
                  : back.text,
              hides,
              over: back.lost.length > 0,
            } satisfies WordsKept,
          ];
        }),
      ) as Record<WordsField, WordsKept>;
    },

    /**
     * What to keep of words an agent wrote, which whoever takes them on was
     * shown with their parts hidden. `own`: what that person wrote before,
     * whose parts are theirs.
     */
    async offered(
      workspaceId: string,
      text: string,
      own: string | null,
      /** What they take the place of. */
      over: string | null = null,
    ): Promise<WordsKept> {
      const [read, before] = await Promise.all([
        marked(workspaceId, text),
        over === null ? undefined : marked(workspaceId, over),
      ]);
      return {
        text,
        hides:
          read === null ||
          read.parts.some(({ value }) => own?.includes(value) !== true),
        over: before === null || (before?.parts.length ?? 0) > 0,
      };
    },

    /**
     * What an agent wrote in place of `text`, with the parts back whose marks
     * it repeats. Null where it holds the mark of anything else, where a part
     * would no longer be hidden in it, or where neither could be told.
     */
    async repeated(
      workspaceId: string,
      field: WordsField,
      text: string,
      written: string,
    ): Promise<Pick<WordsKept, "text" | "hides"> | null> {
      const read = await marked(workspaceId, text);
      const filled =
        read && (await filledFrom(workspaceId, field, written, text, read));
      return !filled || filled.unknown || filled.bare.length > 0
        ? null
        : { text: filled.text, hides: read.parts.length > 0 };
    },
  };
}
