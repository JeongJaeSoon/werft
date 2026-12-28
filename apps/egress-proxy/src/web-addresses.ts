import { approvalInputHash } from "@werft-ai/system/approval-input-hash";
import {
  type GivenDigests,
  givenDigests,
  textsIn,
  type WebAddressDigests,
  webAddressDigests,
  webAddressesIn,
  webAddressOf,
} from "@werft-ai/system/web-addresses";
import type { EgressGrant } from "./credential-grant.ts";
import { hasLookalike } from "./credential-route.ts";
import type { ProxyLogger } from "./logger.ts";

/**
 * The web addresses in an answer whose grant says to tell of them
 * (`notes_addresses`): of a model call, what its web searches found; of an MCP
 * call, what the tool answered with. The authorizer is told, by digest, before
 * the worker is handed what holds them. Untold, the answer goes on as it is:
 * the assistant then reads none of those pages.
 */

/** An answer, or one event of a stream, is read up to this. */
const MAX_READ_CHARS = 8 * 1024 * 1024;
/** What the authorizer takes of one report. */
const MAX_REPORT_BYTES = 1024 * 1024;
const TELL_TIMEOUT_MS = 5_000;
const TELL_TRIES = 2;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * What an MCP call, as it is sent, puts into its tool: its addresses by
 * digest, and the digest an approval of the call is kept under. None for one
 * whose arguments another parser could read elsewhere than they are shown.
 */
export function toolInputOf(
  server: string,
  body: Uint8Array,
): { given: GivenDigests; inputHash?: string } {
  const message = jsonOf(new TextDecoder().decode(body));
  if (!isRecord(message)) return { given: givenDigests(null) };
  const { jsonrpc: _version, method: _method, params, ...rest } = message;
  const { name, ...put } = isRecord(params) ? params : {};
  return {
    given: givenDigests({ ...rest, put }),
    ...(hasLookalike(put, ["arguments"])
      ? {}
      : {
          inputHash: approvalInputHash(
            `mcp__${server}__${name}`,
            put.arguments ?? {},
          ),
        }),
  };
}

/** What came up since it was last asked; null for nothing. */
type Noted = { given: GivenDigests[]; found: Set<string> };
type Notes = {
  /** Whether a stream's event is worth parsing: most are a word of text. */
  wants(data: string): boolean;
  read(message: unknown): void;
  take(): Noted | null;
};

function notesOf(): Pick<Notes, "take"> & Noted {
  const notes = { given: [] as GivenDigests[], found: new Set<string>() };
  return {
    ...notes,
    take() {
      if (notes.given.length === 0 && notes.found.size === 0) return null;
      const noted = { given: [...notes.given], found: new Set(notes.found) };
      notes.given.length = 0;
      notes.found.clear();
      return noted;
    },
  };
}

/** A tool's answer: every address in it. An error may only repeat the call. */
function toolNotes(): Notes {
  const { found, take } = notesOf();
  return {
    wants: (data) => data.includes("//"),
    read(message) {
      if (!isRecord(message) || !isRecord(message.result)) return;
      if (message.result.isError === true) return;
      for (const text of textsIn(message.result).values) {
        for (const address of webAddressesIn(text)) found.add(address);
      }
    },
    take,
  };
}

/**
 * A model's answer: the address of each web search result, and what the search
 * was asked. Nothing the model says itself, nor a result's own text.
 */
function searchNotes(): Notes {
  const { given, found, take } = notesOf();
  /** The searches still being written, by their block. */
  const asked = new Map<unknown, string>();
  const block = (value: unknown, index?: unknown) => {
    if (!isRecord(value)) return;
    if (value.type === "server_tool_use" && value.name === "web_search") {
      if (index === undefined) given.push(givenDigests(value.input));
      else asked.set(index, "");
    }
    if (value.type !== "web_search_tool_result") return;
    if (!Array.isArray(value.content)) return;
    for (const result of value.content) {
      if (!isRecord(result) || typeof result.url !== "string") continue;
      const address = webAddressOf(result.url);
      if (address !== null) found.add(address);
    }
  };
  return {
    wants: (data) => asked.size > 0 || data.includes("web_search"),
    read(message) {
      if (!isRecord(message)) return;
      const { content, content_block: started, index } = message;
      if (Array.isArray(content)) for (const one of content) block(one);
      if (message.type === "content_block_start") block(started, index);
      const before = asked.get(index);
      if (before === undefined) return;
      if (message.type === "content_block_delta" && isRecord(message.delta)) {
        const part = message.delta.partial_json;
        if (typeof part === "string") asked.set(index, before + part);
      }
      if (message.type === "content_block_stop") {
        asked.delete(index);
        given.push(givenDigests(jsonOf(before) ?? before));
      }
    },
    take,
  };
}

/** The data of each event of a stream, as its blank line comes. */
function eventsOf(onData: (data: string) => void) {
  const decoder = new TextDecoder();
  let line = "";
  let data: string[] = [];
  let size = 0;
  let tooLong = false;
  const ended = (whole: string) => {
    if (whole === "") {
      if (data.length > 0 && !tooLong) onData(data.join("\n"));
      data = [];
      size = 0;
      tooLong = false;
    } else if (whole.startsWith("data:")) {
      size += whole.length;
      if (size > MAX_READ_CHARS) tooLong = true;
      if (tooLong) data = [];
      else data.push(whole.slice(5).trimStart());
    }
  };
  return (chunk: Uint8Array) => {
    const parts = (line + decoder.decode(chunk, { stream: true })).split(
      /\r\n|\n|\r(?!$)/,
    );
    line = parts.pop() ?? "";
    for (const part of parts) ended(part);
    if (line.length > MAX_READ_CHARS) {
      tooLong = true;
      line = "data:";
    }
  };
}

/** `body` as it came, each part that holds an address once `tell` was told. */
function telling(
  body: ReadableStream<Uint8Array>,
  contentType: string | null,
  notes: Notes,
  tell: (noted: Noted) => Promise<void>,
): ReadableStream<Uint8Array> {
  const told = async () => {
    const noted = notes.take();
    if (noted !== null) await tell(noted);
  };
  if (contentType?.toLowerCase().startsWith("text/event-stream")) {
    const read = eventsOf((data) => {
      if (notes.wants(data)) notes.read(jsonOf(data));
    });
    return body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        async transform(chunk, controller) {
          read(chunk);
          await told();
          controller.enqueue(chunk);
        },
      }),
    );
  }
  // One JSON value means nothing before its last byte, so only that part of
  // it waits.
  const decoder = new TextDecoder();
  let text: string | null = "";
  let last: Uint8Array | null = null;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (text !== null) text += decoder.decode(chunk, { stream: true });
        if (text !== null && text.length > MAX_READ_CHARS) text = null;
        if (last !== null) controller.enqueue(last);
        last = chunk;
      },
      async flush(controller) {
        if (text !== null) notes.read(jsonOf(text));
        await told();
        if (last !== null) controller.enqueue(last);
      },
    }),
  );
}

export function createAddressNotes(options: {
  authorizer: { url: string; token: string };
  logger: ProxyLogger;
}) {
  const url = new URL("/web-addresses", options.authorizer.url);
  const tell = async (
    grant: EgressGrant,
    source: "search" | "tool",
    noted: Noted,
  ): Promise<void> => {
    const given: GivenDigests = {
      addresses: noted.given.flatMap(({ addresses }) => addresses),
      values: noted.given.flatMap(({ values }) => values),
    };
    const reportOf = (found: readonly WebAddressDigests[]) =>
      JSON.stringify({
        ...grant.charged,
        source,
        ...(noted.given.length === 0 ? {} : { given }),
        found,
      });
    let body = reportOf([...noted.found].map(webAddressDigests));
    if (body.length > MAX_REPORT_BYTES) body = reportOf([]);
    let status: number | null = null;
    for (let tried = 0; tried < TELL_TRIES; tried++) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.authorizer.token}`,
            "content-type": "application/json",
          },
          body,
          redirect: "error",
          signal: AbortSignal.timeout(TELL_TIMEOUT_MS),
        });
        status = response.status;
        await response.body?.cancel();
        if (status < 500) break;
      } catch {
        status = null;
      }
    }
    if (status !== 200) {
      options.logger.warn("An answer's web addresses went untold", {
        ...grant.logFields,
        source,
        status,
      });
    }
  };
  /** `body`, told of on its way when the grant says to. */
  return (
    body: ReadableStream<Uint8Array> | null,
    grant: EgressGrant,
    source: "search" | "tool",
    contentType: string | null,
  ): ReadableStream<Uint8Array> | null =>
    body === null || grant.notesAddresses !== true
      ? body
      : telling(
          body,
          contentType,
          source === "search" ? searchNotes() : toolNotes(),
          (noted) => tell(grant, source, noted),
        );
}
