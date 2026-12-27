import type {
  ConnectMonitoringRequest,
  ConnectMonitoringResponse,
  MonitoringConnection,
  MonitoringResponse,
  TestMonitoringResponse,
} from "@werft-ai/contracts";
import {
  carriedUrlAfter,
  type MonitoringCredential,
  type MonitoringRecord,
  type MonitoringStore,
  type OpenMonitoringRecord,
} from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  type Caller,
  requireSignInAdmin,
  SECRET_STORE_OFF,
  SessionServiceError,
} from "@werft-ai/platform";
import type { EndpointNetworkCheck } from "./delivery.ts";
import { baseUrlOf, credentialOf, sameReceiver } from "./destinations.ts";
import type { MonitoringPipeline } from "./pipeline.ts";

export function monitoringView(record: MonitoringRecord): MonitoringConnection {
  const failing = record.signals.filter(({ failure }) => failure !== null);
  const sent = record.signals.flatMap(({ lastSentAt }) => lastSentAt ?? []);
  return {
    target: record.target,
    has_credential: record.hasCredential,
    state:
      failing.length === 0
        ? "connected"
        : failing.length === record.signals.length
          ? "failing"
          : "partly_failing",
    last_sent_at:
      sent.length === 0
        ? null
        : new Date(Math.max(...sent.map(Number))).toISOString(),
    signals: record.signals.map(({ signal, lastSentAt, failure }) => ({
      signal,
      last_sent_at: lastSentAt?.toISOString() ?? null,
      failure: failure && {
        reason: failure.reason,
        status: failure.status,
        at: failure.at.toISOString(),
      },
    })),
    // Its notice says that traces alone go.
    from_environment:
      record.environmentUrl !== null &&
      record.signals.every(({ signal }) => signal === "traces"),
    updated_at: record.updatedAt.toISOString(),
  };
}

type Refusal = Extract<ConnectMonitoringResponse, { outcome: "refused" }>;

const refused = (
  field: Refusal["field"],
  reason: Refusal["reason"],
): Refusal => ({ outcome: "refused", field, reason });

/**
 * The admins' side of where the server's monitoring data goes. A change is
 * sent through first and stored only when every signal went; until then the
 * connection there is goes on. No answer holds a credential, or a word the
 * receiver wrote.
 */
export function createMonitoringService(deps: {
  authorization: AuthorizationPolicy;
  store: MonitoringStore;
  /** False without a master key: no credential can be stored. */
  secretStoreOn: boolean;
  pipeline: Pick<MonitoringPipeline, "test" | "refresh">;
  network: EndpointNetworkCheck;
}) {
  const { authorization, pipeline, network, store } = deps;

  /** The credential to send with, `ask` when it has to be typed. */
  const credentialFor = (
    { target, credential: typed }: ConnectMonitoringRequest,
    before: OpenMonitoringRecord | null,
  ):
    | { use: MonitoringCredential | null; keep: boolean }
    | "ask"
    | "unreadable" => {
    if (typed === null) return { use: null, keep: false };
    if (typed !== undefined) {
      const use = credentialOf(target, typed);
      return use === null ? "ask" : { use, keep: false };
    }
    // One stored for another address is never sent to this one.
    if (before === null || !sameReceiver(before.target, target))
      return { use: null, keep: false };
    return before.credential === "unreadable"
      ? "unreadable"
      : { use: before.credential, keep: true };
  };

  /** What may be told before anything is sent, on the field it is about. */
  const refusalOf = async (
    { target }: ConnectMonitoringRequest,
    credential: MonitoringCredential | null,
  ): Promise<Refusal | null> => {
    const plain = new URL(baseUrlOf(target)).protocol !== "https:";
    if (target.destination !== "custom") {
      if (plain) return refused("endpoint", "https_required");
      return credential ? null : refused("credential", "credential_required");
    }
    const judged = await network(target.endpoint);
    if ("problem" in judged) {
      if (judged.problem === "address_not_allowed")
        return refused("endpoint", "address_not_allowed");
      return judged.problem === "unreachable"
        ? refused("endpoint", "unreachable")
        : refused("endpoint", "addresses_pending");
    }
    if (judged.network === "private") return null;
    if (plain) return refused("endpoint", "https_required");
    return credential ? null : refused("credential", "credential_required");
  };

  const readView = async () => {
    const record = await store.read();
    return record && monitoringView(record);
  };

  const gone = () =>
    new SessionServiceError(
      "REVISION_CONFLICT",
      "The monitoring connection was changed or removed meanwhile; read it again",
      undefined,
      { reason_code: "monitoring_connection_changed" },
    );

  return {
    async get(caller: Caller): Promise<MonitoringResponse> {
      await requireSignInAdmin(authorization, caller);
      return { connection: await readView() };
    },

    async connect(
      caller: Caller,
      request: ConnectMonitoringRequest,
    ): Promise<ConnectMonitoringResponse> {
      const audit = await requireSignInAdmin(authorization, caller);
      if (request.credential && !deps.secretStoreOn) throw SECRET_STORE_OFF();
      const { target, signals } = request;
      const before = await store.open();
      const credential = credentialFor(request, before);
      if (credential === "ask")
        return refused("credential", "credential_required");
      if (credential === "unreadable")
        return refused("credential", "credential_unreadable");
      const refusal = await refusalOf(request, credential.use);
      if (refusal) return refusal;

      const change: Pick<
        Parameters<MonitoringStore["save"]>[0],
        "target" | "signals" | "credential"
      > = {
        target,
        signals,
        credential: credential.keep ? "keep" : credential.use,
      };
      // Sent as it will be once saved, or a test would prove another request.
      const results = await pipeline.test(
        {
          target,
          credential: credential.use,
          environmentUrl: carriedUrlAfter(before, change),
        },
        signals,
      );
      if (results.some(({ failure }) => failure !== null))
        return { outcome: "failed", results };

      const saved = await store.save({
        ...change,
        includeContent: false,
        ifRevision: before?.revision ?? null,
        audit,
      });
      if (saved === "changed") throw gone();
      await pipeline.refresh();
      const connection = await readView();
      if (!connection) throw gone();
      return { outcome: "connected", connection };
    },

    /** Sends one of each through the connection there is. */
    async test(caller: Caller): Promise<TestMonitoringResponse> {
      await requireSignInAdmin(authorization, caller);
      const record = await store.open();
      if (!record) throw gone();
      const results = await pipeline.test(
        record,
        record.signals.map(({ signal }) => signal),
      );
      for (const { signal, failure } of results)
        await store.recordOutcome({
          revision: record.revision,
          signal,
          failure,
        });
      const connection = await readView();
      if (!connection) throw gone();
      return { results, connection };
    },

    async disconnect(caller: Caller): Promise<MonitoringResponse> {
      const audit = await requireSignInAdmin(authorization, caller);
      await store.disconnect(audit);
      await pipeline.refresh();
      return { connection: null };
    },
  };
}

export type MonitoringService = ReturnType<typeof createMonitoringService>;
