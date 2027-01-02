import { domainToUnicode } from "node:url";
import { approvalInputHash } from "@werft-ai/system/approval-input-hash";
import {
  textsIn,
  webAddressesIn,
  webAddressOf,
} from "@werft-ai/system/web-addresses";
import type { EgressGrant } from "./credential-grant.ts";
import type { ProxyLogger } from "./logger.ts";

/**
 * The web addresses in an answer whose grant says to tell of them
 * (`notes_addresses`): of a model call, what its web searches found; of an MCP
 * call, what the tool answered with. The authorizer is told before the worker
 * is handed what holds them. Untold, the answer goes on as it is: the
 * assistant then reads none of those pages.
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
 * What the authorizer is told of an MCP tool call, as it is sent: the digest
 * an approval of it is kept under, and the folder it names. `body` is as
 * `mcpCallOf` let it through: it has no name another parser could take for
 * the arguments. Empty for any other message.
 */
export function toolInputOf(
  server: string,
  body: Uint8Array,
): { inputHash?: string; toolFolder?: string } {
  const message = jsonOf(new TextDecoder().decode(body));
  if (!isRecord(message) || message.method !== "tools/call") return {};
  const { name, arguments: put } = isRecord(message.params)
    ? message.params
    : {};
  const toolFolder = folderIn(put);
  return {
    inputHash: approvalInputHash(`mcp__${server}__${name}`, put ?? {}),
    ...(toolFolder === undefined ? {} : { toolFolder }),
  };
}

/** A call asked about again while it goes on: nothing of its input is told. */
export const AGAIN = {
  inputHash: undefined,
  toolFolder: undefined,
  regrant: true,
} as const;

/**
 * The `parentId` in a tool's input. One that is no ID, or spelled as another
 * parser may read it too, is told as `?`, which is no folder's.
 */
function folderIn(put: unknown): string | undefined {
  const named = Object.entries(isRecord(put) ? put : {}).filter(
    ([key]) => key.replaceAll("_", "").toLowerCase() === "parentid",
  );
  const [first] = named;
  if (first === undefined) return undefined;
  const [key, id] = first;
  return named.length === 1 &&
    key === "parentId" &&
    typeof id === "string" &&
    /^[\w-]{1,256}$/.test(id)
    ? id
    : "?";
}

/**
 * What came up since it was last asked; null for nothing. The assistant reads
 * a `met` one as it is, and asks its person about an `ask` one.
 */
type Noted = { met: Set<string>; ask: Set<string> };
type Notes = {
  /** Whether a stream's event is worth parsing: most are a word of text. */
  wants(data: string): boolean;
  read(message: unknown): void;
  take(): Noted | null;
};

function notesOf(): Pick<Notes, "take"> & Noted {
  const notes: Noted = { met: new Set(), ask: new Set() };
  return {
    ...notes,
    take() {
      if (notes.met.size === 0 && notes.ask.size === 0) return null;
      const noted = { met: new Set(notes.met), ask: new Set(notes.ask) };
      notes.met.clear();
      notes.ask.clear();
      return noted;
    },
  };
}

/** A tool's answer: every address in it. An error may only repeat the call. */
function toolNotes(): Notes {
  const { ask, take } = notesOf();
  return {
    wants: (data) => data.includes("//"),
    read(message) {
      if (!isRecord(message) || !isRecord(message.result)) return;
      if (message.result.isError === true) return;
      for (const text of textsIn(message.result)) {
        for (const address of webAddressesIn(text)) ask.add(address);
      }
    },
    take,
  };
}

const lettersOf = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

/** `text` with its escapes read, each run on its own: a broken one is left out. */
const decoded = (text: string) =>
  text.replace(/(?:%[0-9a-f]{2})+/gi, (run) =>
    new TextDecoder().decode(Buffer.from(run.replaceAll("%", ""), "hex")),
  );

/** `text` as if it had been escaped once, however often it was. */
const escapedOnce = (text: string) =>
  text.replace(/%(?:25)+(?=[0-9a-f]{2})/gi, "%");

/**
 * Whether what was searched for may have made the address found: it names the
 * address's site or a page of any, or the address holds all its words,
 * wherever they stand and in whatever order.
 */
export function mayComeOf(query: string, address: string): boolean {
  const asked = decoded(query.normalize("NFKC")).toLowerCase();
  if (/\/\//.test(asked)) return true;
  for (const named of webAddressesIn(asked, { bare: true })) {
    const { pathname, search } = new URL(named);
    if (pathname !== "/" || search !== "") return true;
  }
  const { hostname, pathname, search, hash } = new URL(address);
  const site = hostname.replace(/\.$/, "").split(".").slice(-2).join(".");
  if (asked.includes(site) || asked.includes(domainToUnicode(site))) {
    return true;
  }
  const page = pathname + search + hash;
  const held = lettersOf(
    `${domainToUnicode(hostname)}${decoded(page)} ${decoded(escapedOnce(page))}`,
  );
  return asked
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .every((word) => held.includes(lettersOf(word)));
}

/**
 * A model's answer: the address of each web search result, by what the search
 * was asked. Nothing the model says itself, nor a result's own text. One whose
 * search is not in the answer is asked about.
 */
function searchNotes(): Notes {
  const { met, ask, take } = notesOf();
  /** What each search was asked, by its call. */
  const queries = new Map<unknown, string>();
  /** The searches still being written, by their block. */
  const writing = new Map<unknown, { call: unknown; text: string }>();
  const block = (value: unknown, index?: unknown) => {
    if (!isRecord(value)) return;
    if (value.type === "server_tool_use" && value.name === "web_search") {
      const query = textsIn(value.input).join("\n");
      if (index !== undefined) writing.set(index, { call: value.id, text: "" });
      if (query !== "") queries.set(value.id, query);
    }
    if (value.type !== "web_search_tool_result") return;
    if (!Array.isArray(value.content)) return;
    const query = queries.get(value.tool_use_id);
    for (const result of value.content) {
      if (!isRecord(result) || typeof result.url !== "string") continue;
      const address = webAddressOf(result.url);
      if (address === null) continue;
      const own = query === undefined || mayComeOf(query, address);
      (own ? ask : met).add(address);
    }
  };
  return {
    wants: (data) => writing.size > 0 || data.includes("web_search"),
    read(message) {
      if (!isRecord(message)) return;
      const { content, content_block: started, index } = message;
      if (Array.isArray(content)) for (const one of content) block(one);
      if (message.type === "content_block_start") block(started, index);
      const search = writing.get(index);
      if (search === undefined) return;
      if (message.type === "content_block_delta" && isRecord(message.delta)) {
        const part = message.delta.partial_json;
        if (typeof part === "string") search.text += part;
      }
      if (message.type === "content_block_stop") {
        writing.delete(index);
        const query = textsIn(jsonOf(search.text) ?? search.text).join("\n");
        if (query !== "") queries.set(search.call, query);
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
    const reportOf = ({ met, ask }: Noted) =>
      JSON.stringify({ ...grant.charged, met: [...met], ask: [...ask] });
    let body = reportOf(noted);
    if (body.length > MAX_REPORT_BYTES) {
      body = reportOf({ met: new Set(), ask: new Set() });
    }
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
