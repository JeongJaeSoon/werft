/**
 * Local stand-in for the Anthropic Messages API. Speaks both the streaming
 * (SSE) and non-streaming shapes so the Claude Agent SDK, LiteLLM and plain
 * fetch callers can all be pointed at it without a paid model call.
 */

export type AnthropicRequest = {
  messages?: unknown[];
  model?: string;
  stream?: boolean;
  system?: unknown;
  tools?: unknown[];
} & Record<string, unknown>;

export type FakeBlock =
  | { text: string; type: "text" }
  | { signature: string; thinking: string; type: "thinking" }
  | {
      id: string;
      input: Record<string, unknown>;
      name: string;
      type: "tool_use";
    };

export type FakeReply = {
  content: FakeBlock[];
  stopReason: "end_turn" | "tool_use";
  /**
   * Token counts to report, which is how a test makes a reply cost something;
   * a count left out is left out of the answer too.
   */
  usage?: Partial<{ input_tokens: number; output_tokens: number }>;
  /** The auto mode safety check flags this reply's tool calls. */
  flagged?: boolean;
  /**
   * The check's verdict per tool call id, over `flagged`. `unavailable` is
   * a check that gave no verdict for that call, `too_long` one that could
   * not for the length of the conversation.
   */
  verdicts?: Record<
    string,
    "flagged" | "not_flagged" | "unavailable" | "too_long"
  >;
  /**
   * A streamed answer sends its head (`message_start` and the first block's
   * start and delta) at once and the rest this much later, so a test can cut
   * a call that is mid-stream. A client that leaves meanwhile gets no more.
   */
  holdMs?: number;
  /**
   * While `holdMs` keeps the rest back, the open block gets an empty delta
   * this often: an answer still streaming, as a long thought or output is,
   * rather than one gone quiet.
   */
  holdBeatMs?: number;
};

export type RecordedRequest = {
  body: AnthropicRequest;
  headers: Record<string, string>;
  path: string;
  signal: AbortSignal;
};

export type FakeFailure = {
  message?: string;
  status: number;
  type?: string;
};

export type ReplyResolver = (
  request: RecordedRequest,
  index: number,
) => FakeReply | Response | Promise<FakeReply | Response>;

/**
 * A single reply repeats for every request; an array is consumed in order and
 * its last entry repeats once exhausted; a function decides per request.
 */
export type ReplyScript =
  | FakeReply
  | Response
  | ReadonlyArray<FakeReply | Response>
  | ReplyResolver;

export type FakeAnthropicOptions = {
  /** Inject an Anthropic-style error response instead of the scripted reply. */
  failWith?:
    | FakeFailure
    | ((request: RecordedRequest, index: number) => FakeFailure | undefined);
  /**
   * Delay before every response, applied before `failWith` and the reply;
   * a function is asked once per request.
   */
  latencyMs?: number | (() => number);
  /**
   * Asked first for every Messages request; a Response it returns is the
   * answer at once, before `latencyMs`, as a provider turns away a request
   * it has no room for this minute without working on it.
   */
  admit?: (request: RecordedRequest) => Response | undefined;
  /**
   * Serve HTTPS with this certificate, so a client that tunnels TLS through
   * a proxy (`CONNECT`) exercises that path instead of absolute-form HTTP.
   */
  tls?: { cert: string; key: string };
  /** Where to listen; loopback on a free port unless a long-running host says otherwise. */
  listen?: { hostname: string; port: number };
  /** What `GET /v1/models` lists, in order; `FAKE_ANTHROPIC_MODELS` by default. */
  models?: ReadonlyArray<{ id: string; display_name: string }>;
  /** The most models one page holds, whatever `limit` asks for. */
  modelsPageMax?: number;
  /**
   * How many of the latest requests `requests` and `modelRequests` each
   * hold, oldest out first; all by default. A long-running host sets it, as
   * every request carries its whole conversation.
   */
  keepRequests?: number;
  /**
   * Awaited before each Decisions answer, so a test can see what its caller
   * did while the call is with this upstream.
   */
  holdDecision?: () => Promise<void>;
};

export type FakeAnthropicServer = {
  requests: RecordedRequest[];
  /** Every `GET /v1/models`: path with query, and headers. */
  modelRequests: { path: string; headers: Record<string, string> }[];
  stop(): void;
  url: string;
};

const defaultModel = "claude-sonnet-4-5";

export const FAKE_ANTHROPIC_MODELS = [
  { id: "claude-sonnet-5", display_name: "Claude Sonnet 5" },
  { id: "claude-opus-5", display_name: "Claude Opus 5" },
  { id: "claude-haiku-5", display_name: "Claude Haiku 5" },
  { id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5" },
] as const;

/**
 * Anthropic's model list: `limit` per page (20 when not given), the page
 * after `after_id`, `has_more` and the page's first and last ids.
 */
function modelsPage(
  models: ReadonlyArray<{ id: string; display_name: string }>,
  url: URL,
  pageMax: number,
): Response {
  const limit = Math.min(
    Number(url.searchParams.get("limit") ?? "20"),
    pageMax,
  );
  const after = url.searchParams.get("after_id");
  const start =
    after === null ? 0 : models.findIndex((model) => model.id === after) + 1;
  const page = models.slice(start, start + limit);
  return Response.json({
    data: page.map((model) => ({
      type: "model",
      id: model.id,
      display_name: model.display_name,
      created_at: "2026-01-01T00:00:00Z",
    })),
    has_more: start + limit < models.length,
    first_id: page[0]?.id ?? null,
    last_id: page.at(-1)?.id ?? null,
  });
}

/**
 * What every fake Decisions answer reports using. A judgment is charged for
 * its input alone; output is reported as the real API reports it.
 */
export const FAKE_DECISIONS_USAGE = {
  input_tokens: 437,
  output_tokens: 2,
} as const;

type DecisionsBody = {
  model?: string;
  input?: string;
  questions?: { name?: string; choices?: { value?: string }[] }[];
};

/**
 * Each question answered with its first choice, certain, in the shape of
 * packages/platform/src/achievements/decisions-api.fixture.ts. A rule's
 * definition that says `GATE-IF "<text>"` gets the last choice while its
 * evidence does not hold the text.
 */
function decisionsAnswer(body: DecisionsBody) {
  const { input_tokens, output_tokens } = FAKE_DECISIONS_USAGE;
  const [definition = "", evidence = ""] = (body.input ?? "").split(
    "</definition>",
  );
  const needs = /GATE-IF "([^"]+)"/.exec(definition)?.[1];
  const met = needs === undefined || evidence.includes(needs);
  return {
    model: body.model ?? "gpt-6-luna",
    answers: (body.questions ?? []).map((question) => {
      const values = (question.choices ?? []).map(({ value }) => value);
      const choice = values.at(met ? 0 : -1);
      return {
        type: "choice",
        name: question.name,
        choice,
        probabilities: values.map((value) => ({
          value,
          probability: value === choice ? 1 : 0,
        })),
        confidence: 1,
      };
    }),
    usage: {
      input_tokens,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens,
      total_tokens: input_tokens + output_tokens,
    },
  };
}

export function startFakeAnthropicServer(
  replies: ReplyScript,
  options: FakeAnthropicOptions = {},
): FakeAnthropicServer {
  const requests: RecordedRequest[] = [];
  const modelRequests: FakeAnthropicServer["modelRequests"] = [];
  const resolve = toResolver(replies);
  const keep = options.keepRequests ?? Number.POSITIVE_INFINITY;
  const trim = (log: unknown[]) => {
    if (log.length > keep) log.splice(0, log.length - keep);
  };
  let received = 0;
  const server = Bun.serve({
    hostname: options.listen?.hostname ?? "127.0.0.1",
    port: options.listen?.port ?? 0,
    ...(options.tls === undefined ? {} : { tls: options.tls }),
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/v1/models") {
        modelRequests.push({
          path: `${url.pathname}${url.search}`,
          headers: Object.fromEntries(request.headers.entries()),
        });
        trim(modelRequests);
        return modelsPage(
          options.models ?? FAKE_ANTHROPIC_MODELS,
          url,
          options.modelsPageMax ?? 1000,
        );
      }
      if (request.method === "POST" && url.pathname === "/v1/decisions") {
        const body = (await request.json()) as DecisionsBody;
        server.timeout(request, 0);
        await options.holdDecision?.();
        return Response.json(decisionsAnswer(body));
      }
      if (request.method !== "POST" || !url.pathname.endsWith("/messages")) {
        return new Response("not found", { status: 404 });
      }
      const recorded: RecordedRequest = {
        body: (await request.json()) as AnthropicRequest,
        headers: Object.fromEntries(request.headers.entries()),
        path: `${url.pathname}${url.search}`,
        signal: request.signal,
      };
      const index = received++;
      requests.push(recorded);
      trim(requests);
      const refused = options.admit?.(recorded);
      if (refused !== undefined) return refused;
      // A delayed answer or a held stream is silent past Bun's idle timeout
      // (10 s), which would cut it; a real provider keeps the call open.
      server.timeout(request, 0);
      const latencyMs =
        typeof options.latencyMs === "function"
          ? options.latencyMs()
          : options.latencyMs;
      if (latencyMs !== undefined && latencyMs > 0) await Bun.sleep(latencyMs);
      const failure =
        typeof options.failWith === "function"
          ? options.failWith(recorded, index)
          : options.failWith;
      if (failure !== undefined) return errorResponse(failure);
      const reply = await resolve(recorded, index);
      if (reply instanceof Response) return reusable(reply);
      return anthropicResponse(
        recorded.body.model ?? defaultModel,
        reply,
        recorded.body.stream === true,
        recorded.body.safeguards !== undefined,
      );
    },
  });
  return {
    requests,
    modelRequests,
    stop: () => server.stop(true),
    url: `${options.tls === undefined ? "http" : "https"}://${options.listen?.hostname ?? "127.0.0.1"}:${server.port}`,
  };
}

export function textReply(text: string): FakeReply {
  return { content: [{ type: "text", text }], stopReason: "end_turn" };
}

export function toolReply(
  name: string,
  input: Record<string, unknown>,
  id = `toolu_${crypto.randomUUID()}`,
): FakeReply {
  return toolsReply([{ id, input, name }]);
}

export function toolsReply(
  tools: Array<{ id: string; input: Record<string, unknown>; name: string }>,
): FakeReply {
  return {
    content: tools.map(({ id, input, name }) => ({
      type: "tool_use" as const,
      id,
      input,
      name,
    })),
    stopReason: "tool_use",
  };
}

export function serverError(status = 500, message = "Internal server error") {
  return { message, status, type: "api_error" } satisfies FakeFailure;
}

export function overloadedError(message = "Overloaded") {
  return {
    message,
    status: 529,
    type: "overloaded_error",
  } satisfies FakeFailure;
}

export function quotaError(message = "Rate limit exceeded") {
  return {
    message,
    status: 429,
    type: "rate_limit_error",
  } satisfies FakeFailure;
}

export function errorResponse(failure: FakeFailure): Response {
  return Response.json(
    {
      type: "error",
      error: {
        type: failure.type ?? "api_error",
        message: failure.message ?? `HTTP ${failure.status}`,
      },
    },
    {
      status: failure.status,
      headers: { "request-id": `req_${crypto.randomUUID()}` },
    },
  );
}

// A scripted Response may be served more than once, so hand out a copy and
// keep the original body unread.
export function reusable(response: Response): Response {
  const copy = response.clone();
  return new Response(copy.body, {
    headers: copy.headers,
    status: copy.status,
    statusText: copy.statusText,
  });
}

function toResolver(replies: ReplyScript): ReplyResolver {
  if (typeof replies === "function") return replies;
  if (Array.isArray(replies)) {
    const script = replies as ReadonlyArray<FakeReply | Response>;
    if (script.length === 0) {
      throw new Error("Fake Anthropic reply script must not be empty");
    }
    return (_request, index) =>
      script[Math.min(index, script.length - 1)] as FakeReply | Response;
  }
  return () => replies as FakeReply | Response;
}

/**
 * The auto mode safety check's verdict, allowing every tool call. The Claude
 * engine in auto mode asks the API to run the check with a top-level
 * `safeguards` field and reads this from the reply; a reply without it makes
 * the engine refuse the calls the check would judge.
 */
function allowAllSafeguards(reply: FakeReply) {
  return [
    {
      type: "dangerous_tool_use",
      status: {
        type: "available",
        tool_uses: Object.fromEntries(
          reply.content.flatMap((block) =>
            block.type === "tool_use"
              ? [[block.id, verdictOf(reply, block.id)]]
              : [],
          ),
        ),
      },
    },
  ];
}

function verdictOf(reply: FakeReply, id: string) {
  const verdict =
    reply.verdicts?.[id] ??
    (reply.flagged === true ? "flagged" : "not_flagged");
  if (verdict === "too_long") {
    return { type: "unavailable", reason: "input_too_long" };
  }
  return verdict === "unavailable"
    ? { type: "unavailable", reason: "error" }
    : { type: "evaluated", outcome: verdict };
}

function anthropicResponse(
  model: string,
  reply: FakeReply,
  stream: boolean,
  safeguards: boolean,
): Response {
  const verdict = safeguards
    ? { safeguard_results: allowAllSafeguards(reply) }
    : {};
  const message = {
    id: `msg_${crypto.randomUUID()}`,
    type: "message",
    role: "assistant",
    model,
    content: reply.content,
    stop_reason: reply.stopReason,
    stop_sequence: null,
    // The API always says where it ran; a call that does not say is priced
    // at the highest geo multiplier.
    usage: {
      inference_geo: "global",
      ...(reply.usage ?? { input_tokens: 1, output_tokens: 4 }),
    },
  };
  const requestId = `req_${crypto.randomUUID()}`;
  if (!stream) {
    return Response.json(
      { ...message, ...verdict },
      { headers: { "request-id": requestId } },
    );
  }

  const events: Array<Record<string, unknown>> = [
    {
      type: "message_start",
      message: { ...message, content: [], stop_reason: null },
    },
  ];
  for (const [index, block] of reply.content.entries()) {
    if (block.type === "text") {
      events.push(
        {
          type: "content_block_start",
          index,
          content_block: { type: "text", text: "" },
        },
        {
          type: "content_block_delta",
          index,
          delta: { type: "text_delta", text: block.text },
        },
      );
    } else if (block.type === "thinking") {
      events.push(
        {
          type: "content_block_start",
          index,
          content_block: { type: "thinking", thinking: "", signature: "" },
        },
        {
          type: "content_block_delta",
          index,
          delta: { type: "thinking_delta", thinking: block.thinking },
        },
        {
          type: "content_block_delta",
          index,
          delta: { type: "signature_delta", signature: block.signature },
        },
      );
    } else {
      events.push(
        {
          type: "content_block_start",
          index,
          content_block: {
            type: "tool_use",
            id: block.id,
            name: block.name,
            input: {},
          },
        },
        {
          type: "content_block_delta",
          index,
          delta: {
            type: "input_json_delta",
            partial_json: JSON.stringify(block.input),
          },
        },
      );
    }
    events.push({ type: "content_block_stop", index });
  }
  events.push(
    {
      type: "message_delta",
      delta: {
        stop_reason: reply.stopReason,
        stop_sequence: null,
        ...verdict,
      },
      usage: { output_tokens: message.usage.output_tokens },
    },
    { type: "message_stop" },
  );
  const sse = (part: Array<Record<string, unknown>>) =>
    part
      .map(
        (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join("");
  const headers = {
    "cache-control": "no-cache",
    "content-type": "text/event-stream",
    "request-id": requestId,
  };
  if (reply.holdMs === undefined) {
    return new Response(sse(events), { headers });
  }
  const { holdBeatMs, holdMs } = reply;
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let beats: ReturnType<typeof setInterval> | undefined;
  const beat = sse([
    {
      type: "content_block_delta",
      index: 0,
      delta:
        reply.content[0]?.type === "tool_use"
          ? { type: "input_json_delta", partial_json: "" }
          : reply.content[0]?.type === "thinking"
            ? { type: "thinking_delta", thinking: "" }
            : { type: "text_delta", text: "" },
    },
  ]);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(sse(events.slice(0, 3))));
      if (holdBeatMs !== undefined) {
        beats = setInterval(
          () => controller.enqueue(encoder.encode(beat)),
          holdBeatMs,
        );
      }
      timer = setTimeout(() => {
        clearInterval(beats);
        controller.enqueue(encoder.encode(sse(events.slice(3))));
        controller.close();
      }, holdMs);
    },
    cancel() {
      clearInterval(beats);
      clearTimeout(timer);
    },
  });
  return new Response(body, { headers });
}
