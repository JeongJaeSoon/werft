import {
  MESSAGE_FILES_MAX,
  type SlackUserKind,
  type TurnFileHeld,
  turnFileIdSchema,
} from "@werft-ai/contracts";
import { z } from "zod";

/** A file attached to a post: its Slack id, and the name Slack gives with it. */
export type SlackPostFile = {
  id: string;
  name: string | null;
  /** Why no session may read it. */
  held?: TurnFileHeld;
};

const fileSchema = z.object({
  id: turnFileIdSchema,
  name: z.string().nullish(),
  mode: z.string().optional(),
});

// A name is a label here, never a path: one line of it, as long as is kept.
const nameOf = (name: string | null | undefined) =>
  (name ?? "")
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ")
    .trim()
    .slice(0, 255)
    .trim() || null;

/**
 * The files attached to a post, each once. An app without the scope to read
 * files is sent their ids alone (`x_files`). A file deleted since is a
 * tombstone, and none.
 */
export function slackPostFiles(post: {
  files?: unknown;
  x_files?: unknown;
}): SlackPostFile[] {
  const files = new Map<string, SlackPostFile>();
  for (const one of Array.isArray(post.files) ? post.files : []) {
    const file = fileSchema.safeParse(one);
    if (!file.success || file.data.mode === "tombstone") continue;
    files.set(file.data.id, { id: file.data.id, name: nameOf(file.data.name) });
  }
  for (const id of Array.isArray(post.x_files) ? post.x_files : []) {
    if (!turnFileIdSchema.safeParse(id).success || files.has(id)) continue;
    files.set(id, { id, name: null });
  }
  return [...files.values()];
}

/** Marks the line of a post that names its files, for who reads its text. */
export const SLACK_FILES_MARK = "\u{1F4CE}";

/**
 * A post's text as Slack sends it, with its files' names under it, so a post
 * of files alone still says something. Escaped as Slack escapes a text.
 */
export function textWithFileNames(
  text: string,
  files: readonly SlackPostFile[],
): string {
  if (files.length === 0) return text;
  const names = files
    .map((file) => file.name ?? file.id)
    .join(", ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return `${text}${text.trim() === "" ? "" : "\n\n"}${SLACK_FILES_MARK} ${names}`;
}

const NAMES_LINE = new RegExp(`(?:^|\\n\\n)${SLACK_FILES_MARK} [^\\n]*$`, "u");

/** The writer's own words alone, for what is judged on them. */
export const withoutFileNames = (text: string) => text.replace(NAMES_LINE, "");

/**
 * A person's post with files is their post like any other, its files named
 * under its text: Slack gives it a subtype of its own (`file_share`), and no
 * text when they wrote none. A bot's stays as it is, with no files.
 */
export function postWithFiles<
  P extends {
    text: string;
    subtype?: string | undefined;
    bot_id?: string | undefined;
    files?: unknown;
    x_files?: unknown;
  },
>(
  post: P,
): Omit<P, "files" | "x_files" | "subtype"> & {
  subtype?: string;
  files?: SlackPostFile[];
} {
  const { files: raw, x_files, subtype, ...rest } = post;
  const person = post.bot_id === undefined;
  const files = person ? slackPostFiles({ files: raw, x_files }) : [];
  return {
    ...rest,
    text: textWithFileNames(post.text, files),
    ...(subtype === undefined || (person && subtype === "file_share")
      ? {}
      : { subtype }),
    ...(files.length === 0 ? {} : { files }),
  };
}

/**
 * The files of a post by who wrote it. Those of a person of another
 * organization, or of someone Slack does not tell about, are held, and so are
 * those past what one message may bring: a turn names them and says why.
 */
export function filesFrom(
  files: readonly SlackPostFile[] | undefined,
  writer: SlackUserKind | "unknown" | undefined,
): { files?: SlackPostFile[] } {
  if (files === undefined || files.length === 0) return {};
  const held: TurnFileHeld | undefined =
    writer === "member" || writer === "guest"
      ? undefined
      : writer === "external"
        ? "outsider"
        : "unknown_poster";
  return {
    files: files.map((file, index) => {
      const why = held ?? (index < MESSAGE_FILES_MAX ? undefined : "too_many");
      return why === undefined ? file : { ...file, held: why };
    }),
  };
}
