// Fixtures shared by the ingest tests: an OTLP/JSON batch builder and in-memory ports.

import { randomUUID } from "node:crypto";
import {
  CONVERSATION_LEASE_HEADERS,
  type ConversationId,
  type ConversationTurnId,
  conversationRuntimeIdSchema,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
} from "@werft-ai/contracts";
import { type TraceId, turnTraceId } from "@werft-ai/observability";
import { type ConversationRuntimeToken, holdsLease } from "@werft-ai/platform";
import type {
  AttemptAuthenticator,
  ConversationRuntimeLane,
  ConversationTurnHold,
  ConversationTurnHolders,
  ConversationTurnLease,
  DropCounter,
  DropReason,
  IngestAttempt,
  SpanSink,
  TurnTraceDirectory,
} from "../ingest/ports.ts";

export const SESSION = "00000000-0000-4000-8000-000000000001";
export const TURN_TRACE = turnTraceId(SESSION, 1);

type Attr = [string, string | number | boolean];

function otlpAttributes(attributes: readonly Attr[]) {
  return attributes.map(([key, value]) => ({
    key,
    value:
      typeof value === "string"
        ? { stringValue: value }
        : typeof value === "boolean"
          ? { boolValue: value }
          : { intValue: String(value) },
  }));
}

export interface SpanInput {
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  name?: string;
  attributes?: Attr[];
  eventAttributes?: Attr[];
  linkAttributes?: Attr[];
  resource?: Attr[];
  statusMessage?: string;
}

let counter = 0;

export function batch(...spans: SpanInput[]): string {
  const resource = spans[0]?.resource ?? [];
  return JSON.stringify({
    resourceSpans: [
      {
        resource: { attributes: otlpAttributes(resource) },
        scopeSpans: [
          {
            scope: { name: "worker", version: "1" },
            spans: spans.map((s) => {
              counter += 1;
              return {
                traceId: s.traceId ?? TURN_TRACE,
                spanId: s.spanId ?? counter.toString(16).padStart(16, "0"),
                ...(s.parentSpanId === undefined
                  ? {}
                  : { parentSpanId: s.parentSpanId }),
                name: s.name ?? "werft.tool",
                kind: 1,
                startTimeUnixNano: "1700000000000000000",
                endTimeUnixNano: "1700000001000000000",
                attributes: otlpAttributes(s.attributes ?? []),
                events: [
                  {
                    name: "event",
                    timeUnixNano: "1700000000500000000",
                    attributes: otlpAttributes(s.eventAttributes ?? []),
                  },
                ],
                links: [
                  {
                    traceId: TURN_TRACE,
                    spanId: "00000000000000ff",
                    attributes: otlpAttributes(s.linkAttributes ?? []),
                  },
                ],
                status:
                  s.statusMessage === undefined
                    ? { code: 0 }
                    : { code: 2, message: s.statusMessage },
              };
            }),
          },
        ],
      },
    ],
  });
}

export function attemptOf(
  overrides: Partial<IngestAttempt> = {},
): IngestAttempt {
  return {
    sessionId: SESSION,
    attemptId: "att_1",
    executionId: "exe_1",
    executionGeneration: 3,
    workspaceId: "11111111-1111-4111-8111-111111111111",
    agentId: "22222222-2222-4222-8222-222222222222",
    fence: { state: "held" },
    ...overrides,
  };
}

export function authenticatorOf(
  tokens: Record<string, IngestAttempt>,
): AttemptAuthenticator {
  return { authenticate: async (token) => tokens[token] ?? null };
}

export function turnsOf(traceIds: readonly TraceId[]): TurnTraceDirectory {
  return { traceIdsOf: async () => new Set(traceIds) };
}

/** `authenticatorOf`, counting how often the session lane asked it. */
export class CountingAuthenticator implements AttemptAuthenticator {
  calls = 0;
  constructor(private readonly tokens: Record<string, IngestAttempt>) {}
  async authenticate(token: string) {
    this.calls += 1;
    return this.tokens[token] ?? null;
  }
}

export const RUNTIME_BEARER = "runtime-bearer-of-these-tests";
/** Another runtime's. */
export const RUNTIME_OTHER_BEARER = "previous-runtime-bearer-of-these-tests";

export interface TurnRow {
  readonly lease: ConversationTurnLease;
  /** The runtime token the lease was taken under; null for none named. */
  readonly tokenId: string | null;
  /** `held`: leased and not run out; `queued` has no lease to match. */
  readonly state: "queued" | "held" | "ended";
  readonly lostForMs: number;
  readonly leaseExpired: boolean;
  readonly workspaceId: string;
  readonly agentId: string;
  readonly conversationId: ConversationId;
  readonly traceContext: string | null;
}

/**
 * Queue rows answered as the store's read answers them: ids matched in any
 * case, the row's own id returned in lower case. Counts its reads.
 */
export class TurnTable implements ConversationTurnHolders {
  reads = 0;
  private readonly rows = new Map<string, TurnRow>();

  add(
    lease: ConversationTurnLease,
    row: Partial<Omit<TurnRow, "lease">> = {},
  ): TurnRow {
    const added: TurnRow = {
      lease,
      tokenId: RUNTIME_TOKEN.id,
      state: "held",
      lostForMs: 0,
      leaseExpired: false,
      workspaceId: randomUUID(),
      agentId: randomUUID(),
      conversationId: randomUUID() as ConversationId,
      traceContext: null,
      ...row,
    };
    this.rows.set(lease.turnId.toLowerCase(), added);
    return added;
  }

  async holdOf(
    lease: ConversationTurnLease,
    token: ConversationRuntimeToken,
  ): Promise<ConversationTurnHold> {
    this.reads += 1;
    const row = this.rows.get(lease.turnId.toLowerCase());
    if (row === undefined) return "unknown_turn";
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    if (
      row.state === "queued" ||
      !same(row.lease.leaseId, lease.leaseId) ||
      !same(row.lease.runtimeId, lease.runtimeId) ||
      !holdsLease(row.tokenId, token)
    ) {
      return "not_holder";
    }
    return {
      turnId: row.lease.turnId.toLowerCase() as ConversationTurnId,
      held: row.state === "held",
      lostForMs: row.state === "held" ? 0 : row.lostForMs,
      leaseExpired: row.leaseExpired,
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      conversationId: row.conversationId,
      traceContext: row.traceContext,
    };
  }
}

/** The runtime tokens the two bearers are. */
export const RUNTIME_TOKEN: ConversationRuntimeToken = {
  id: "0b5c8d0e-1f2a-4b3c-8d4e-5f6a7b8c9d01",
  seat: "runtime-0",
  origin: "enrolled",
};
export const RUNTIME_OTHER_TOKEN: ConversationRuntimeToken = {
  id: "0b5c8d0e-1f2a-4b3c-8d4e-5f6a7b8c9d02",
  seat: "runtime-1",
  origin: "enrolled",
};

export function runtimeLaneOf(table: TurnTable): ConversationRuntimeLane {
  return {
    runtimeTokenOf: async (token) =>
      token === RUNTIME_BEARER
        ? RUNTIME_TOKEN
        : token === RUNTIME_OTHER_BEARER
          ? RUNTIME_OTHER_TOKEN
          : null,
    turns: table,
  };
}

export function newLease(): ConversationTurnLease {
  return {
    turnId: conversationTurnIdSchema.parse(randomUUID()),
    runtimeId: conversationRuntimeIdSchema.parse(randomUUID()),
    leaseId: conversationTurnLeaseIdSchema.parse(randomUUID()),
  };
}

export function leaseHeaders(
  lease: Record<keyof ConversationTurnLease, string>,
): Record<string, string> {
  return {
    [CONVERSATION_LEASE_HEADERS.turnId]: lease.turnId,
    [CONVERSATION_LEASE_HEADERS.runtimeId]: lease.runtimeId,
    [CONVERSATION_LEASE_HEADERS.leaseId]: lease.leaseId,
  };
}

export class RecordingSink implements SpanSink {
  readonly sent: Awaited<Parameters<SpanSink["send"]>[0]>[number][] = [];
  async send(spans: Parameters<SpanSink["send"]>[0]) {
    this.sent.push(...spans);
  }
}

export class CountingDrops implements DropCounter {
  readonly counts: Partial<Record<DropReason, number>> = {};
  dropped(reason: DropReason, count: number) {
    this.counts[reason] = (this.counts[reason] ?? 0) + count;
  }
}

/** Log lines as another process of Werft hands them in. */
export function postLines(
  body: string,
  token = "tok",
  headers: Record<string, string> = {},
): Request {
  return new Request("http://ingest.test/v1/logs", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/x-ndjson",
      ...headers,
    },
    body,
  });
}

export function post(
  body: string,
  token = "tok",
  headers: Record<string, string> = {},
): Request {
  return new Request("http://ingest.test/v1/traces", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...headers,
    },
    body,
  });
}
