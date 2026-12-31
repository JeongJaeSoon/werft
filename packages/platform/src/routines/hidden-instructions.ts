import { createHash } from "node:crypto";
import {
  type CheckedForWorkspace,
  checkedByWerft,
  fillHidden,
  type MarkedText,
  markHidden,
  SecretFilterError,
  withheldTextFor,
} from "@werft-ai/system";
import { SessionServiceError } from "../access-control/index.ts";
import { badRequest } from "./routine-times.ts";

// A routine keeps its instructions as they were written, and its runs are
// asked them so. Whoever did not write them reads them with what the masking
// rules find hidden, and what they save keeps the hidden parts as they were.

/** What a save says beside the text, of the parts hidden in what was read. */
export type HiddenPartsSent = {
  hidden_digest?: string | undefined;
  drop_hidden?: boolean | undefined;
};

/** Instructions as one person reads them. */
export type InstructionsShown = {
  instructions: string;
  /** Names what was shown where a part of it is hidden; sent with a save. */
  hidden_digest?: string;
};

/** What a save keeps. */
export type InstructionsKept = {
  instructions: string;
  hiddenFromWriter: boolean;
  /** A hidden part was written over. */
  overHidden: boolean;
};

const digestOf = (shown: string) =>
  createHash("sha256").update(shown).digest("hex");

const readAgain = () =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    "What is hidden in the instructions is not what you read: read the routine again",
    undefined,
    { reason_code: "routine_changed" },
  );

const notTold = () =>
  new SessionServiceError(
    "BACKEND_UNAVAILABLE",
    "What is hidden in the instructions could not be told, retry later",
    { afterSeconds: 1 },
  );

/** `checked`: by the rules of the workspace the routine is of. */
export function hiddenInstructions(
  checked: CheckedForWorkspace = checkedByWerft,
) {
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
    written: string,
    text: string,
    { parts }: MarkedText,
  ) => byRules(workspaceId, () => fillHidden(written, text, parts));

  return {
    /** `wrote`: the reader wrote every part of them. */
    async shown(
      workspaceId: string,
      text: string,
      wrote: boolean,
    ): Promise<InstructionsShown> {
      if (wrote) return { instructions: text };
      const read = await marked(workspaceId, text);
      if (read === null) return { instructions: withheldTextFor(text) };
      return {
        instructions: read.shown,
        ...(read.parts.length > 0 && { hidden_digest: digestOf(read.shown) }),
      };
    },

    /**
     * What to keep of what a person sent for `text`. One who was shown it with
     * parts hidden sends their marks back, and the parts return to where those
     * are. Refused, with nothing said of the parts: marks of another reading,
     * a part that the words now around it would leave to be seen, and one that
     * is gone, unless `drop_hidden` says it is to go.
     */
    async kept(
      workspaceId: string,
      text: string,
      wrote: boolean,
      sent: { instructions: string } & HiddenPartsSent,
    ): Promise<InstructionsKept> {
      if (wrote) {
        const { instructions } = sent;
        return { instructions, hiddenFromWriter: false, overHidden: false };
      }
      const read = await marked(workspaceId, text);
      if (read === null) throw notTold();
      const { shown, parts } = read;
      const digest = parts.length === 0 ? undefined : digestOf(shown);
      if (sent.hidden_digest !== digest) throw readAgain();
      const filled = await filledFrom(
        workspaceId,
        sent.instructions,
        text,
        read,
      );
      if (filled === null) throw notTold();
      if (filled.unknown) {
        throw badRequest(
          "hidden_part_unknown",
          "The instructions hold a mark of a hidden part that is not one of theirs: take it out, or read the routine again",
        );
      }
      if (filled.bare.length > 0) {
        throw badRequest(
          "hidden_part_uncovered",
          "With the words now around it, a hidden part of the instructions would no longer be hidden: leave the words beside its mark as they were, or take the mark out",
        ).withDetails({ uncovered: filled.bare });
      }
      if (filled.lost.length > 0 && sent.drop_hidden !== true) {
        throw badRequest(
          "hidden_part_missing",
          "A hidden part of the instructions is not in what you sent: put its mark back, or send `drop_hidden` to save without it",
        ).withDetails({ missing: filled.lost });
      }
      return {
        instructions: filled.text,
        hiddenFromWriter: filled.lost.length < parts.length,
        overHidden: filled.lost.length > 0,
      };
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
      /** The instructions they take the place of. */
      over: string | null = null,
    ): Promise<InstructionsKept> {
      const [read, before] = await Promise.all([
        marked(workspaceId, text),
        over === null ? undefined : marked(workspaceId, over),
      ]);
      return {
        instructions: text,
        hiddenFromWriter:
          read === null ||
          read.parts.some(({ value }) => own?.includes(value) !== true),
        overHidden: before === null || (before?.parts.length ?? 0) > 0,
      };
    },

    /**
     * What an agent wrote in place of `text`, with the parts back whose marks
     * it repeats. Null where it holds the mark of anything else, where a part
     * would no longer be hidden in it, or where neither could be told.
     */
    async repeated(
      workspaceId: string,
      text: string,
      written: string,
    ): Promise<{ instructions: string; hides: boolean } | null> {
      const read = await marked(workspaceId, text);
      const filled =
        read && (await filledFrom(workspaceId, written, text, read));
      return !filled || filled.unknown || filled.bare.length > 0
        ? null
        : { instructions: filled.text, hides: read.parts.length > 0 };
    },
  };
}

export type HiddenInstructions = ReturnType<typeof hiddenInstructions>;
