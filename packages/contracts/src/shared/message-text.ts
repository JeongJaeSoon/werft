import { z } from "zod";
import { REPOSITORY_INSTRUCTIONS_MAX_BYTES } from "./agent-card.ts";

export const MESSAGE_MAX_BYTES = 32 * 1024;
export const PAYLOAD_TOO_LARGE_ISSUE = "PAYLOAD_TOO_LARGE";
export const REQUEST_BODY_MAX_BYTES = 64 * 1024;
/**
 * An agent save may carry `agents_md` up to its own refusal size; the rest of
 * the body keeps the default room.
 */
export const AGENT_SAVE_BODY_MAX_BYTES =
  REPOSITORY_INSTRUCTIONS_MAX_BYTES + REQUEST_BODY_MAX_BYTES;
const utf8 = new TextEncoder();
/** Whether the text is within a session message's size. */
export const fitsMessage = (text: string): boolean =>
  utf8.encode(text).length <= MESSAGE_MAX_BYTES;
const TOO_LARGE = {
  message: `Message exceeds ${MESSAGE_MAX_BYTES} UTF-8 bytes`,
  // Lets HTTP handlers answer 413 instead of the generic 400.
  params: { code: PAYLOAD_TOO_LARGE_ISSUE },
};
export const messageTextSchema = z
  .string()
  .min(1)
  .refine(fitsMessage, TOO_LARGE)
  .meta({ description: `At most ${MESSAGE_MAX_BYTES} bytes of UTF-8` });
/**
 * A message a client sends. Stored and queued messages keep
 * `messageTextSchema`, so one written before the blank rule still reads.
 */
export const messageInputSchema = messageTextSchema
  // "" is already refused by the length check; one issue is enough.
  .refine((text) => text === "" || text.trim() !== "", {
    message: "Message is blank",
  })
  .meta({
    description: `At most ${MESSAGE_MAX_BYTES} bytes of UTF-8, not whitespace alone`,
  });
/**
 * A client's message that may come with files. Whoever takes it refuses one
 * with neither text nor files (`saysSomething`).
 */
export const messageWithFilesInputSchema = z
  .string()
  .refine(fitsMessage, TOO_LARGE)
  .meta({
    description: `At most ${MESSAGE_MAX_BYTES} bytes of UTF-8. Empty or whitespace alone only when \`file_ids\` names a file; the names of the files count toward the size.`,
  });
export const saysSomething = (body: {
  message: string;
  file_ids?: readonly string[] | undefined;
}): boolean => body.message.trim() !== "" || (body.file_ids?.length ?? 0) > 0;
export const MESSAGE_BLANK = {
  message: "Message is blank",
  path: ["message"],
  // Named beside the faults of other fields, as a field's own fault is.
  when: ({ value }: { value: unknown }) =>
    typeof (value as { message?: unknown } | null)?.message === "string",
};
