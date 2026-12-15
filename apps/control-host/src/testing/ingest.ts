// Fixtures shared by the ingest tests: an OTLP/JSON batch builder and in-memory ports.

import { randomUUID } from "node:crypto";
import {
  type ConversationId,
  type ConversationTurnId,
  conversationRuntimeIdSchema,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
} from "@werft-ai/contracts";
import { type TraceId, turnTraceId } from "@werft-ai/observability";
import { LEASE_HEADERS } from "../ingest/conversation-lane.ts";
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
/** The bearer being rotated out, still taken. */
export const RUNTIME_PREVIOUS_BEARER = "previous-runtime-bearer-of-these-tests";

export interface TurnRow {
  readonly lease: ConversationTurnLease;
  /** `held`: leased and not run out; `queued` has no lease to match. */
  readonly state: "queued" | "held" | "ended";
  readonly lostForMs: number;
  readonly leaseExpired: boolean;
  readonly workspaceId: string;
  readonly agentId: string;
  readonly conversationId: ConversationId;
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
      state: "held",
      lostForMs: 0,
      leaseExpired: false,
      workspaceId: randomUUID(),
      agentId: randomUUID(),
      conversationId: randomUUID() as ConversationId,
      ...row,
    };
    this.rows.set(lease.turnId.toLowerCase(), added);
    return added;
  }

  async holdOf(lease: ConversationTurnLease): Promise<ConversationTurnHold> {
    this.reads += 1;
    const row = this.rows.get(lease.turnId.toLowerCase());
    if (row === undefined) return "unknown_turn";
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    if (
      row.state === "queued" ||
      !same(row.lease.leaseId, lease.leaseId) ||
      !same(row.lease.runtimeId, lease.runtimeId)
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
    };
  }
}

export function runtimeLaneOf(table: TurnTable): ConversationRuntimeLane {
  return {
    isRuntimeBearer: (token) =>
      token === RUNTIME_BEARER || token === RUNTIME_PREVIOUS_BEARER,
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
    [LEASE_HEADERS.turnId]: lease.turnId,
    [LEASE_HEADERS.runtimeId]: lease.runtimeId,
    [LEASE_HEADERS.leaseId]: lease.leaseId,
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
