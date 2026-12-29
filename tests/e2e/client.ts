/**
 * What tests/e2e drives the stack with: the public /v1 API over HTTP and
 * nothing else — no database, no bucket, no import from apps/. A step that
 * needs more than a curl user has is not a quickstart step. The one
 * exception is test scaffolding, not product: the fake Messages API's
 * control port, which says when a scripted model call is in flight.
 */
import { createHash } from "node:crypto";

export type E2eEnv = {
  apiKey: string;
  /**
   * Another key of the same owner, for approving and rejecting push
   * requests: a workspace key never approves a session it started itself
   * (`self_approval`).
   */
  approveKey?: string;
  /**
   * The session cookie of a signed-in person who answers permission requests
   * and questions: no API key answers them.
   */
  approveCookie?: string;
  apiUrl: string;
  messagesUrl: string;
  /** The agent every session of the suite runs; see e2eStack. */
  agentId?: string;
  /** The agent a session without a repository runs; see e2eStack. */
  noRepositoryAgentId?: string;
};

/** Where the stack listens, before anyone has signed in to it. */
export type E2eUrls = Pick<E2eEnv, "apiUrl" | "messagesUrl">;

/**
 * The stack tests/e2e/run.sh started; the suite never starts one. A stack on
 * a real or local model runs no fake Messages API, so its suite passes
 * `needsMessages: false` and gets an empty messagesUrl.
 */
export function e2eEnv({ needsMessages = true } = {}): E2eUrls {
  const apiUrl = process.env.E2E_API_URL;
  const messagesUrl = process.env.E2E_MESSAGES_URL ?? "";
  if (!apiUrl || (needsMessages && !messagesUrl)) {
    throw new Error(
      `E2E_API_URL${needsMessages ? " and E2E_MESSAGES_URL are" : " is"} unset: run tests/e2e/run.sh, or source its vars.sh (E2E_UP_ONLY=1)`,
    );
  }
  return { apiUrl, messagesUrl };
}

export const REPOSITORY_ID = "sample-app";
export const E2E_AGENT_SLUG = "e2e-runner";
/** A monthly budget no suite spends; with none an agent runs for no one. */
export const E2E_BUDGET_USD = 1_000_000;

/**
 * Derived from the stack's owner secret, so every suite on one stack, and a
 * second run on it, logs in as the people the first one made.
 */
export function passwordOf(ownerSecret: string, email: string): string {
  return createHash("sha256")
    .update(`${ownerSecret}:${email}`)
    .digest("base64url")
    .slice(0, 24);
}

/** The stack's first owner and workspace, as bootstrap takes them. */
export function e2eOwnerBody(ownerSecret: string) {
  const email = "e2e-owner@example.test";
  return {
    email,
    password: passwordOf(ownerSecret, email),
    display_name: "E2E Owner",
    workspace_name: "Verify",
    workspace_slug: "verify",
  };
}

/**
 * The session cookie of the stack's first owner, in the `verify` workspace
 * tests/fixtures/settings/fake-model.json allows. A stack bootstraps once,
 * from the setup link its runner took (`setupToken`), so every suite asks for
 * the same owner: the first call makes it; the rest find the link spent (401)
 * or the owner made (409) and log in.
 */
export async function firstOwnerCookie(
  apiUrl: string,
  ownerSecret: string,
  setupToken?: string,
): Promise<string> {
  const owner = e2eOwnerBody(ownerSecret);
  const post = (path: string, body: unknown) =>
    fetch(`${apiUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": crypto.randomUUID(),
        "x-requested-with": "werft-web",
      },
      body: JSON.stringify(body),
    });
  if (setupToken) {
    const booted = await post("/v1/auth/bootstrap", {
      setup_token: setupToken,
      ...owner,
    });
    if (![201, 401, 409].includes(booted.status)) {
      throw new Error(`bootstrap answered ${booted.status}`);
    }
  }
  const login = await post("/v1/auth/login", {
    email: owner.email,
    password: owner.password,
  });
  const cookie = login.headers
    .getSetCookie()
    .find((value) => value.startsWith("__Host-werft_session="))
    ?.split(";")[0];
  if (login.status !== 200 || !cookie) {
    throw new Error(
      `the first owner could not log in (${login.status}): no setup link made it, or another owner bootstrapped this stack`,
    );
  }
  return cookie;
}

/** The stack's first owner, from E2E_OWNER_SECRET and E2E_SETUP_TOKEN. */
export function e2eOwnerCookie(apiUrl: string): Promise<string> {
  const ownerSecret = process.env.E2E_OWNER_SECRET ?? "";
  if (!ownerSecret) {
    throw new Error(
      "E2E_OWNER_SECRET is unset: run tests/e2e/run.sh, or source its vars.sh (E2E_UP_ONLY=1)",
    );
  }
  return firstOwnerCookie(
    apiUrl,
    ownerSecret,
    process.env.E2E_SETUP_TOKEN || undefined,
  );
}

const madeAgents: { apiUrl: string; cookie: string; agentId: string }[] = [];

/** Records an agent this process made, for `deleteMadeAgents` to remove. */
export function deleteAtEnd(
  apiUrl: string,
  cookie: string,
  agentId: string,
): void {
  madeAgents.push({ apiUrl, cookie, agentId });
}

/**
 * Deletes what `deleteAtEnd` recorded, as the console's delete does, so a
 * stack that outlives the run keeps none of it. Every suite that makes an
 * agent runs this in its last `afterAll`.
 */
export async function deleteMadeAgents(): Promise<void> {
  const results = await Promise.allSettled(
    madeAgents.splice(0).map(async ({ apiUrl, cookie, agentId }) => {
      const response = await fetch(`${apiUrl}/v1/agents/${agentId}`, {
        method: "DELETE",
        headers: { cookie, "x-requested-with": "werft-web" },
      });
      if (response.status !== 200) {
        throw new Error(
          `DELETE /v1/agents/${agentId} answered ${response.status}: ${await response.text()}`,
        );
      }
    }),
  );
  const failed = results.filter((one) => one.status === "rejected");
  if (failed.length > 0) {
    throw new Error(failed.map((one) => String(one.reason)).join("; "));
  }
}

/**
 * The stack as a suite drives it: the first owner's agent on the stack's
 * connection (the first `GET /v1/connections` lists, or E2E_CONNECTION_ID),
 * released on the sample repository and activated, and a personal key of
 * that owner, which starts sessions on it. Every session runs an agent
 * release; a key from before workspaces names none. Made once per stack:
 * a later suite finds the agent and reuses its active release.
 */
export async function e2eStack({
  needsMessages = true,
  connectionId = process.env.E2E_CONNECTION_ID,
  repositoryId = REPOSITORY_ID,
  recover = true,
}: {
  needsMessages?: boolean;
  connectionId?: string | undefined;
  /** The repository the agent's settings name. */
  repositoryId?: string;
  /** Whether the key carries `sessions:recover`. */
  recover?: boolean;
} = {}): Promise<E2eEnv & { agentId: string }> {
  const env = e2eEnv({ needsMessages });
  const cookie = await e2eOwnerCookie(env.apiUrl);
  const web = async <T>(
    status: number,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> => {
    const response = await fetch(`${env.apiUrl}${path}`, {
      method,
      headers: {
        cookie,
        "x-requested-with": "werft-web",
        ...(method === "POST"
          ? { "idempotency-key": crypto.randomUUID() }
          : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? null : JSON.stringify(body),
    });
    const text = await response.text();
    if (response.status !== status) {
      throw new Error(
        `${method} ${path} answered ${response.status}, expected ${status}: ${text}`,
      );
    }
    return (text === "" ? null : JSON.parse(text)) as T;
  };
  const { items: connections } = await web<{
    items: { id: string; models: string[] }[];
  }>(200, "GET", "/v1/connections");
  const connection =
    connectionId === undefined
      ? connections[0]
      : connections.find((item) => item.id === connectionId);
  const model = connection?.models[0];
  if (connection === undefined || model === undefined) {
    throw new Error("the stack offers no connection with a model");
  }
  // One agent per connection a suite asks for, and a second one whose
  // settings name no repository: a session's repository is its settings'.
  const baseSlug =
    connectionId === undefined ? E2E_AGENT_SLUG : `e2e-${connectionId}`;
  const agents = await web<{
    items: { id: string; slug: string; activation_revision: number }[];
  }>(200, "GET", "/v1/agents?limit=100");
  const publishedAgent = async (
    slug: string,
    repository: string | null,
  ): Promise<string> => {
    const existing = agents.items.find((agent) => agent.slug === slug);
    if (existing && existing.activation_revision >= 0) return existing.id;
    type Made = {
      agent: { id: string; activation_revision: number };
      versions: { id: string }[];
    };
    // An agent an earlier suite made but could not publish is published now,
    // not made again (its slug is taken).
    const made: Made = existing
      ? await web<Made>(200, "GET", `/v1/agents/${existing.id}`)
      : await makeAgent(slug, repository);
    if (!existing) deleteAtEnd(env.apiUrl, cookie, made.agent.id);
    // Set after creation, since the upgrade suite makes its agent on an
    // older release: that one takes no budget then, and wants `tokens` here.
    const budget = (body: object) =>
      web(200, "PUT", `/v1/agents/${made.agent.id}/budget-limit`, body);
    await budget({ cost_usd: E2E_BUDGET_USD }).catch(() =>
      budget({ cost_usd: E2E_BUDGET_USD, tokens: null }),
    );
    const path = `/v1/agents/${made.agent.id}`;
    const settings = {
      version_id: made.versions[0]?.id,
      connection_id: connection.id,
      ...(repository === null ? {} : { repository_id: repository }),
    };
    type Saved = { id: string };
    // v0.6.18, which the upgrade suite starts from, knows the settings only
    // as a release.
    const saved = await web<{ settings: Saved }>(
      200,
      "POST",
      `${path}/settings`,
      settings,
    ).catch(async () => ({
      settings: (
        await web<{ release: Saved }>(200, "POST", `${path}/releases`, settings)
      ).release,
    }));
    const activate = (named: object) =>
      web(200, "POST", `${path}/activate`, {
        ...named,
        expected_revision: made.agent.activation_revision,
      });
    await activate({ settings_id: saved.settings.id }).catch(() =>
      activate({ release_id: saved.settings.id }),
    );
    return made.agent.id;
  };
  const makeAgent = async (slug: string, repository: string | null) => {
    const { team } = await web<{ team: { id: string } }>(
      201,
      "POST",
      "/v1/teams",
      { name: `e2e-${crypto.randomUUID().slice(0, 8)}` },
    );
    // An agent's managing team needs an active member.
    const me = await web<{ user: { id: string } }>(200, "GET", "/v1/auth/me");
    await web(200, "POST", `/v1/teams/${team.id}/members`, {
      user_id: me.user.id,
    });
    return web<{
      agent: { id: string; activation_revision: number };
      versions: { id: string }[];
    }>(201, "POST", "/v1/agents", {
      slug,
      name: `E2E runner (${connection.id}${repository === null ? ", no repository" : ""})`,
      managing_team_id: team.id,
      card: {
        role: "e2e runner",
        instructions: "Do what the scripted prompt says.",
        language: "en",
        model,
        capabilities: { mcp: null },
        rules: [],
      },
    });
  };
  const agentId = await publishedAgent(baseSlug, repositoryId);
  const noRepositoryAgentId = await publishedAgent(`${baseSlug}-norepo`, null);
  const key = await web<{ secret: string }>(201, "POST", "/v1/api-keys", {
    kind: "personal",
    scopes: [
      "sessions:read",
      "sessions:write",
      "sessions:approve",
      "sessions:control",
      ...(recover ? ["sessions:recover"] : []),
    ],
  });
  const approver = await web<{ secret: string }>(201, "POST", "/v1/api-keys", {
    kind: "personal",
    scopes: ["sessions:read", "sessions:approve"],
  });
  return {
    ...env,
    apiKey: key.secret,
    approveKey: approver.secret,
    approveCookie: cookie,
    agentId,
    noRepositoryAgentId,
  };
}

export type Step = {
  delayMs?: number;
  input: Record<string, unknown>;
  tool: string;
  /** What auto mode's check says of the call; absent, that it may run. */
  verdict?: "flagged";
};

/**
 * A prompt the compose fake Messages API plays as written
 * (packages/testkit/src/fakes/scripted-messages.ts): each step is one tool call,
 * then the final text ends the turn.
 */
export function scripted(
  id: string,
  steps: Step[],
  final: string,
  finalDelayMs?: number,
  thinking?: boolean,
): string {
  const spec = {
    id,
    steps,
    final,
    ...(finalDelayMs === undefined ? {} : { finalDelayMs }),
    ...(thinking ? { thinking } : {}),
  };
  return `GATE-SPEC ${JSON.stringify(spec)}`;
}

export const bash = (command: string): Step => ({
  tool: "Bash",
  input: { command, description: command },
});

export const write = (path: string, content: string): Step => ({
  tool: "Write",
  input: { file_path: path, content },
});

/** A question the model asks, which waits for a person on a question card. */
export const question = (prompt: string): Step => ({
  tool: "AskUserQuestion",
  input: {
    questions: [
      {
        question: prompt,
        header: "Pick",
        options: [
          { label: "First", description: "the first" },
          { label: "Second", description: "the second" },
        ],
        multiSelect: false,
      },
    ],
  },
});

export type ApiResponse<T> = { body: T; headers: Headers; status: number };

export type ErrorBody = {
  error: {
    code: string;
    details?: Record<string, unknown>;
    message: string;
    retryable: boolean;
  };
};

export type SessionDetail = {
  admission_state: string;
  attention: ({ code: string } & Record<string, unknown>) | null;
  checkpoint_revision: number | null;
  current_turn_id: string | null;
  durability: {
    checkpoint_pending_reason: string | null;
    checkpoint_revision: number | null;
    last_checkpointed_turn_id: string | null;
    last_completed_turn_id: string | null;
  };
  id: string;
  pending_request_count: number;
  queued_turn_count: number;
  repository_id: string | null;
  revision: number;
  status: string;
};

export type Turn = { id: string; status: string } & Record<string, unknown>;

export type Receipt = {
  error: unknown;
  id: string;
  operation: string;
  result: Record<string, unknown> | null;
  status: "accepted" | "succeeded" | "failed" | "unknown";
};

export type PendingRequest = {
  classifier_limit?: { count: number; kind: string };
  input: Record<string, unknown>;
  kind: "permission" | "question";
  request_id: string;
  tool?: string;
  turn_id: string;
};

const TERMINAL_TURN = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "outcome_unknown",
]);

export class Api {
  constructor(private readonly env: E2eEnv) {}

  async request<T>(
    method: string,
    path: string,
    body?: unknown,
    idempotencyKey: string | null = method === "POST"
      ? crypto.randomUUID()
      : null,
  ): Promise<ApiResponse<T>> {
    // A push request's approval or rejection goes under the other key: the
    // one that started the session is refused (`self_approval`).
    const key =
      method === "POST" &&
      /\/push-requests\/[^/]+\/(approve|reject)$/.test(path)
        ? (this.env.approveKey ?? this.env.apiKey)
        : this.env.apiKey;
    const answerCookie =
      method === "POST" && /\/answers$/.test(path)
        ? this.env.approveCookie
        : undefined;
    const headers: Record<string, string> =
      answerCookie === undefined
        ? { authorization: `Bearer ${key}` }
        : { cookie: answerCookie, "x-requested-with": "werft-web" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (idempotencyKey !== null) headers["idempotency-key"] = idempotencyKey;
    const response = await fetch(`${this.env.apiUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? null : JSON.stringify(body),
    });
    const text = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      body: (text === "" ? null : JSON.parse(text)) as T,
    };
  }

  /** The body of a response that must have had `status`; anything else throws with it. */
  async expect<T>(
    status: number,
    method: string,
    path: string,
    body?: unknown,
    idempotencyKey?: string | null,
  ): Promise<T> {
    const response = await this.request<T>(method, path, body, idempotencyKey);
    if (response.status !== status) {
      throw new Error(
        `${method} ${path} answered ${response.status}, expected ${status}: ${JSON.stringify(response.body)}`,
      );
    }
    return response.body;
  }

  /**
   * A session of the stack's agent (e2eStack); `repositoryId: null`
   * leaves `repository_id` out of the body.
   */
  createSession(
    message: string,
    idempotencyKey?: string,
    repositoryId: string | null = REPOSITORY_ID,
  ) {
    if (this.env.agentId === undefined) {
      throw new Error("this Api names no agent: build it from e2eStack()");
    }
    return this.request<{
      receipt_id: string;
      session_id: string;
      status: string;
      turn_id: string;
    }>(
      "POST",
      "/v1/sessions",
      {
        agent_id:
          repositoryId === null
            ? (this.env.noRepositoryAgentId ?? this.env.agentId)
            : this.env.agentId,
        ...(repositoryId === null ? {} : { repository_id: repositoryId }),
        message,
      },
      idempotencyKey,
    );
  }

  session(id: string) {
    return this.expect<SessionDetail>(200, "GET", `/v1/sessions/${id}`);
  }

  usage(sessionId: string) {
    return this.expect<{
      budget_exceeded: boolean;
      cost: { amount_usd: string | number; complete: boolean };
      token_count: number;
    }>(200, "GET", `/v1/sessions/${sessionId}/usage`);
  }

  turn(sessionId: string, turnId: string) {
    return this.expect<Turn>(
      200,
      "GET",
      `/v1/sessions/${sessionId}/turns/${turnId}`,
    );
  }

  send(sessionId: string, message: string) {
    return this.expect<{ receipt_id: string; turn_id: string }>(
      202,
      "POST",
      `/v1/sessions/${sessionId}/messages`,
      { message },
    );
  }

  async pending(sessionId: string): Promise<PendingRequest[]> {
    const body = await this.expect<{ items: PendingRequest[] }>(
      200,
      "GET",
      `/v1/sessions/${sessionId}/pending-requests`,
    );
    return body.items;
  }

  allow(sessionId: string, requestId: string) {
    return this.expect<{ receipt_id: string }>(
      202,
      "POST",
      `/v1/sessions/${sessionId}/answers`,
      { request_id: requestId, kind: "permission", action: "allow" },
    );
  }

  deny(sessionId: string, requestId: string, reason = "denied by the suite") {
    return this.expect<{ receipt_id: string }>(
      202,
      "POST",
      `/v1/sessions/${sessionId}/answers`,
      {
        request_id: requestId,
        kind: "permission",
        action: "deny",
        reason,
      },
    );
  }

  /** Picks the first option of a `question` step's one question. */
  answerQuestion(sessionId: string, requestId: string) {
    return this.expect<{ receipt_id: string }>(
      202,
      "POST",
      `/v1/sessions/${sessionId}/answers`,
      {
        request_id: requestId,
        kind: "question",
        answers: [{ question_id: "q0", selected_option_ids: ["q0o0"] }],
      },
    );
  }

  /** A control operation's first response, whatever its status. */
  control(sessionId: string, operation: string, body: unknown) {
    return this.request<
      { receipt_id: string; receipt_status: string } | ErrorBody
    >("POST", `/v1/sessions/${sessionId}/${operation}`, body);
  }

  receipt(id: string) {
    return this.expect<Receipt>(200, "GET", `/v1/receipts/${id}`);
  }

  /**
   * Waits until the fake Messages API has received the call for `step` of
   * the script `specId` (the final text is step `steps.length`), so a
   * control sent next lands while that call is in flight.
   */
  async modelCallSeen(specId: string, step: number): Promise<void> {
    await poll(`model call ${specId}#${step}`, 180_000, async () => {
      const calls = await this.modelCalls(specId);
      return calls.some((call) => call.step === step) ? true : null;
    });
  }

  /**
   * Every call the fake Messages API recorded for the script `specId`, with
   * the ids of the earlier prompts the engine sent along as history.
   */
  async modelCalls(
    specId: string,
  ): Promise<Array<{ history: string[]; step: number | null }>> {
    const response = await fetch(
      `${this.env.messagesUrl}/requests?spec=${encodeURIComponent(specId)}`,
    );
    return (await response.json()) as Array<{
      history: string[];
      step: number | null;
    }>;
  }

  /** Polls until the turn reaches a terminal status and returns it. */
  async settledTurn(
    sessionId: string,
    turnId: string,
    timeoutMs = 180_000,
  ): Promise<Turn> {
    return poll(
      `turn ${turnId} of ${sessionId} to settle`,
      timeoutMs,
      async () => {
        const turn = await this.turn(sessionId, turnId);
        return TERMINAL_TURN.has(turn.status) ? turn : null;
      },
    );
  }

  /**
   * Settles a turn, allowing every permission request it raises; any other
   * question fails it.
   */
  async settleAllowing(
    sessionId: string,
    turnId: string,
    timeoutMs = 180_000,
  ): Promise<Turn> {
    const answered = new Set<string>();
    return poll(`turn ${turnId} of ${sessionId}`, timeoutMs, async () => {
      const turn = await this.turn(sessionId, turnId);
      if (TERMINAL_TURN.has(turn.status)) return turn;
      for (const request of await this.pending(sessionId)) {
        if (request.turn_id !== turnId || answered.has(request.request_id)) {
          continue;
        }
        if (request.kind !== "permission") {
          throw new Error(`turn ${turnId} asked: ${JSON.stringify(request)}`);
        }
        answered.add(request.request_id);
        await this.allow(sessionId, request.request_id);
      }
      return null;
    });
  }

  /** Polls the session until `accept` holds for its detail. */
  async sessionUntil(
    sessionId: string,
    what: string,
    accept: (detail: SessionDetail) => boolean,
    timeoutMs = 180_000,
  ): Promise<SessionDetail> {
    return poll(`${sessionId} ${what}`, timeoutMs, async () => {
      const detail = await this.session(sessionId);
      return accept(detail) ? detail : null;
    });
  }

  async pendingUntil(
    sessionId: string,
    count: number,
    timeoutMs = 180_000,
  ): Promise<PendingRequest[]> {
    return poll(
      `${count} pending request(s) on ${sessionId}`,
      timeoutMs,
      async () => {
        const items = await this.pending(sessionId);
        return items.length >= count ? items : null;
      },
    );
  }

  async receiptUntil(
    id: string,
    accept: (receipt: Receipt) => boolean,
    timeoutMs = 180_000,
  ): Promise<Receipt> {
    return poll(`receipt ${id}`, timeoutMs, async () => {
      const receipt = await this.receipt(id);
      return accept(receipt) ? receipt : null;
    });
  }

  /**
   * Reads the SSE stream from the start until `stop` sees the event it
   * waits for, and returns every event read.
   */
  async events(
    sessionId: string,
    stop: (event: SseEvent) => boolean,
    timeoutMs = 180_000,
    /** Replays strictly after this event id; the whole history without it. */
    lastEventId?: string,
    /** Called once the server has accepted the stream, before any event is read. */
    onOpen?: () => void,
  ): Promise<SseEvent[]> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    const seen: SseEvent[] = [];
    try {
      const response = await fetch(
        `${this.env.apiUrl}/v1/sessions/${sessionId}/events`,
        {
          headers: {
            authorization: `Bearer ${this.env.apiKey}`,
            ...(lastEventId === undefined
              ? {}
              : { "last-event-id": lastEventId }),
          },
          signal: abort.signal,
        },
      );
      if (response.status !== 200 || response.body === null) {
        throw new Error(`events answered ${response.status}`);
      }
      onOpen?.();
      for await (const event of parseSse(response.body)) {
        seen.push(event);
        if (stop(event)) return seen;
      }
      throw new Error(`event stream ended; saw ${describe(seen)}`);
    } catch (error) {
      if (abort.signal.aborted) {
        throw new Error(
          `no matching event in ${timeoutMs}ms; saw ${describe(seen)}`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  }
}

export type SseEvent = {
  data: { data: Record<string, unknown>; turn_id: string | null };
  event: string;
  id: string;
};

function describe(events: SseEvent[]): string {
  return events.map((event) => event.event).join(",") || "nothing";
}

async function* parseSse(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<SseEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let end = buffer.indexOf("\n\n");
    while (end >= 0) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      end = buffer.indexOf("\n\n");
      const fields: Record<string, string> = {};
      for (const line of frame.split("\n")) {
        if (line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        if (colon < 0) continue;
        const value = line.slice(colon + 1).replace(/^ /, "");
        const key = line.slice(0, colon);
        fields[key] = key in fields ? `${fields[key]}\n${value}` : value;
      }
      if (fields.event === undefined || fields.data === undefined) continue;
      yield {
        id: fields.id ?? "",
        event: fields.event,
        data: JSON.parse(fields.data),
      };
    }
  }
}

export async function poll<T>(
  what: string,
  timeoutMs: number,
  attempt: () => Promise<T | null>,
  intervalMs = 500,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await attempt();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(intervalMs);
  }
}
