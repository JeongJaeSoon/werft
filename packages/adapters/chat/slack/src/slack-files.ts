/** Whether a person's post of this subtype is their words, files beside or not. */
export const writtenAsText = (subtype: string | undefined) =>
  subtype === undefined ||
  subtype === "thread_broadcast" ||
  subtype === "file_share";

/** How many files a post, or an edit's message, came with. */
export function slackFileCount(post: {
  subtype?: unknown;
  files?: unknown;
}): number {
  const named = Array.isArray(post.files) ? post.files.length : 0;
  return post.subtype === "file_share" ? Math.max(named, 1) : named;
}

const NOTE = /\n\n\[\d+ files? came with this message\.[^\]]*\]$/;

/**
 * A post's text with a line saying what came with it, so the agent can say it
 * read none of it. A post of files alone has no text to take, and stays empty.
 */
export function withFilesNote(text: string, files: number): string {
  if (files === 0) return text;
  if (text.trim() === "") return "";
  const came = files === 1 ? "1 file" : `${files} files`;
  return `${text}\n\n[${came} came with this message. You were not given what is in them and cannot open them: say so in your answer, and ask for what you need as text.]`;
}

/** The writer's own words alone, for what is judged on them. */
export const withoutFilesNote = (text: string) => text.replace(NOTE, "");
