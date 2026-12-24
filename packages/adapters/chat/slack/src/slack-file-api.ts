import {
  TURN_FILE_MAX_BYTES,
  type TurnFileKind,
  type TurnFileUnread,
} from "@werft-ai/contracts";
import { z } from "zod";
import {
  SLACK_API_URL,
  SlackApiError,
  type SlackApiOptions,
  slackCaller,
} from "./slack-config-api.ts";

/**
 * The bot scope reading a file needs. An app without it is sent its messages
 * all the same, and says of a file that it cannot read it.
 */
export const SLACK_FILES_SCOPE = "files:read";

/** Where Slack keeps the files uploaded to it. */
const SLACK_FILES_ORIGIN = "https://files.slack.com";
const DOWNLOAD_TIMEOUT_MS = 60_000;

const fileInfoAnswer = z.object({
  file: z.object({
    mode: z.string().optional(),
    is_external: z.boolean().optional(),
    size: z.number().optional(),
    url_private_download: z.string().optional(),
    url_private: z.string().optional(),
  }),
});

const GONE = new Set(["file_not_found", "file_deleted", "not_visible"]);
const NOT_ALLOWED = new Set([
  "missing_scope",
  "no_permission",
  "access_denied",
]);

export type SlackFileRead =
  | { outcome: "read"; bytes: Uint8Array; kind: TurnFileKind }
  | { outcome: "unread"; reason: TurnFileUnread };

const unread = (reason: TurnFileUnread): SlackFileRead => ({
  outcome: "unread",
  reason,
});

/**
 * Reads files uploaded to Slack with the agent's bot token. The token goes to
 * the Web API and to Slack's own file host, and nowhere a file or a redirect
 * points besides: a file kept elsewhere is not read. `maxBytes` holds for the
 * bytes that arrive, whatever size Slack says.
 */
export function createSlackFileReader(
  options: SlackApiOptions & { maxBytes?: number } = {},
) {
  const call = slackCaller(options);
  const fetchImpl = options.fetch ?? fetch;
  const maxBytes = options.maxBytes ?? TURN_FILE_MAX_BYTES;
  const apiUrl = options.apiUrl ?? SLACK_API_URL;
  // A stand-in for Slack serves its files itself.
  const filesOrigin =
    new URL(apiUrl).origin === new URL(SLACK_API_URL).origin
      ? SLACK_FILES_ORIGIN
      : new URL(apiUrl).origin;

  return {
    async read(botToken: string, fileId: string): Promise<SlackFileRead> {
      let file: z.infer<typeof fileInfoAnswer>["file"];
      try {
        ({ file } = await call(
          "files.info",
          { token: botToken, body: new URLSearchParams({ file: fileId }) },
          fileInfoAnswer,
        ));
      } catch (error) {
        if (!(error instanceof SlackApiError) || !error.answered) throw error;
        if (GONE.has(error.code)) return unread("deleted");
        if (NOT_ALLOWED.has(error.code)) return unread("no_permission");
        throw error;
      }
      if (file.mode === "tombstone") return unread("deleted");
      const url = URL.parse(
        file.url_private_download ?? file.url_private ?? "",
      );
      if (
        file.is_external === true ||
        file.mode === "external" ||
        url === null ||
        url.origin !== filesOrigin
      ) {
        return unread("external");
      }
      if ((file.size ?? 0) > maxBytes) return unread("too_large");
      const response = await fetchImpl(url.href, {
        headers: { Authorization: `Bearer ${botToken}` },
        // Slack answers a token it does not take with its sign-in page's
        // address; the token is not carried on to that or any other.
        redirect: "manual",
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        if (response.status === 404 || response.status === 410) {
          return unread("deleted");
        }
        return unread(response.status < 500 ? "no_permission" : "failed");
      }
      const bytes = await bodyWithin(response, maxBytes);
      if (bytes === null) return unread("too_large");
      return readable(bytes) ?? unread("unsupported");
    },
  };
}

/** The body, or null once it is past `max`: no more of it is taken. */
async function bodyWithin(
  response: Response,
  max: number,
): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body ?? []) {
    total += chunk.byteLength;
    // Leaving the loop ends the download.
    if (total > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const startsWith = (bytes: Uint8Array, text: string, at = 0) =>
  Buffer.from(bytes.subarray(at, at + text.length)).toString("latin1") === text;

/**
 * What the bytes are, whatever name or type the file was given: a picture or
 * PDF by how it starts, and text by having no NUL. UTF-16, the text that has
 * them, is made UTF-8. Null for the rest.
 */
function readable(bytes: Uint8Array): SlackFileRead | null {
  const as = (kind: TurnFileKind, body = bytes): SlackFileRead => ({
    outcome: "read",
    bytes: body,
    kind,
  });
  if (startsWith(bytes, "\x89PNG\r\n\x1a\n")) return as("png");
  if (startsWith(bytes, "\xff\xd8\xff")) return as("jpg");
  if (startsWith(bytes, "GIF8")) return as("gif");
  if (startsWith(bytes, "RIFF") && startsWith(bytes, "WEBP", 8)) {
    return as("webp");
  }
  if (startsWith(bytes, "%PDF-")) return as("pdf");
  for (const [mark, encoding] of [
    ["\xff\xfe", "utf-16le"],
    ["\xfe\xff", "utf-16be"],
  ] as const) {
    if (startsWith(bytes, mark)) {
      const text = new TextDecoder(encoding).decode(bytes);
      return as("txt", new TextEncoder().encode(text));
    }
  }
  return bytes.includes(0) ? null : as("txt");
}
