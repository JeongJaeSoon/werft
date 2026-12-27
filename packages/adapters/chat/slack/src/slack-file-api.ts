import {
  TURN_FILE_MAX_BYTES,
  type TurnFileKind,
  type TurnFileNotRead,
} from "@werft-ai/contracts";
import { z } from "zod";
import { rateLimitedBy } from "./slack-api-error.ts";
import {
  SLACK_API_URL,
  SlackApiError,
  type SlackApiOptions,
  slackCaller,
} from "./slack-config-api.ts";

/** Where Slack keeps the files uploaded to it. */
const SLACK_FILES_ORIGIN = "https://files.slack.com";
const TRANSFER_TIMEOUT_MS = 90_000;

// A stand-in for Slack keeps its files itself.
const filesOriginOf = ({ apiUrl = SLACK_API_URL }: SlackApiOptions) =>
  new URL(apiUrl).origin === new URL(SLACK_API_URL).origin
    ? SLACK_FILES_ORIGIN
    : new URL(apiUrl).origin;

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

/** `bin`: neither a picture, a PDF nor text; what it is, its opener finds out. */
export type SlackFileKind = TurnFileKind | "bin";

export type SlackFileRead =
  | { outcome: "read"; bytes: Uint8Array; kind: SlackFileKind }
  | { outcome: "unread"; reason: TurnFileNotRead };

const unread = (reason: TurnFileNotRead): SlackFileRead => ({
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
  const filesOrigin = filesOriginOf(options);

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
        if (error.code === "missing_scope") return unread("no_permission");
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
        signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        if (response.status === 404 || response.status === 410) {
          return unread("deleted");
        }
        return unread("failed");
      }
      const bytes = await bodyWithin(response, maxBytes);
      if (bytes === null) return unread("too_large");
      return told(bytes);
    },
  };
}

const uploadUrlAnswer = z.object({
  upload_url: z.string(),
  file_id: z.string().min(1),
});

/**
 * Hands Slack a file's bytes and answers Slack's id of it. Nobody sees it
 * until a post names it (`SlackBotSender.postFiles`), so one handed in twice
 * shows once. Throws `SlackApiError` when Slack did not take it.
 */
export function createSlackFileUploader(options: SlackApiOptions = {}) {
  const call = slackCaller(options);
  const fetchImpl = options.fetch ?? fetch;
  const filesOrigin = filesOriginOf(options);
  return async (
    token: string,
    file: { name: string; bytes: Uint8Array },
  ): Promise<string> => {
    const method = "files.getUploadURLExternal";
    const { upload_url, file_id } = await call(
      method,
      {
        token,
        body: new URLSearchParams({
          filename: file.name,
          length: String(file.bytes.byteLength),
        }),
      },
      uploadUrlAnswer,
    );
    const url = URL.parse(upload_url);
    if (url?.origin !== filesOrigin) {
      throw new SlackApiError(method, "unexpected_answer", false, {
        failure: "unexpected_answer",
      });
    }
    let response: Response;
    try {
      response = await fetchImpl(url.href, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: new Blob([file.bytes as Uint8Array<ArrayBuffer>]),
        redirect: "manual",
        signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS),
      });
    } catch {
      throw new SlackApiError("files.upload", "unreachable", false, {
        failure: "unreachable",
      });
    }
    await response.body?.cancel();
    if (response.status === 429) throw rateLimitedBy("files.upload", response);
    if (response.status !== 200) {
      throw new SlackApiError(
        "files.upload",
        `http_${response.status}`,
        false,
        { httpStatus: response.status, failure: "http_status" },
      );
    }
    return file_id;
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
 * them, is made UTF-8. The rest is kept as it came.
 */
function told(bytes: Uint8Array): SlackFileRead {
  const as = (kind: SlackFileKind, body = bytes): SlackFileRead => ({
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
      try {
        const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
        return as("txt", new TextEncoder().encode(text));
      } catch {
        // Not text after all: rewritten, it would be broken.
        return as("bin");
      }
    }
  }
  return as(bytes.includes(0) ? "bin" : "txt");
}
