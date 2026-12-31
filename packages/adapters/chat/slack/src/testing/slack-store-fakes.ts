/**
 * In-memory stand-ins for the Slack app stores and the App Configuration
 * API, for unit and route tests. They keep the stores' contracts (the lease,
 * `creating` before the call, secrets sealed with the record) so a test of
 * the service exercises the same outcomes the Postgres stores give.
 */
import { randomBytes } from "node:crypto";
import {
  BOT_SCOPES,
  SLACK_ASSISTANT_SETTING,
  SLACK_PEOPLE_KINDS_MAX_AGE_MS,
  type SlackAppCleanup,
  type SlackAppSecretPurpose,
  type SlackInboundDropReason,
  type SlackInboundEventStatus,
  type SlackUserKind,
} from "@werft-ai/contracts";
import {
  type AgentIdentityRecord,
  type AgentIdentityStore,
  type ConfigTokenSummary,
  type CreatedSurfaceApp,
  changedList,
  lastFour,
  type RotatedConfigToken,
  type SecretAudit,
  type SecretSlot,
  type SecretStore,
  type SecretSummary,
  type SurfaceAppAgent,
  type SurfaceAppApprovalStore,
  type SurfaceAppRecord,
  type SurfaceAppStore,
  type SurfaceConfigTokenStore,
  type SurfaceInboundClaim,
  type SurfaceInboundEventInput,
  type SurfaceInboundEventStore,
  type SurfaceInboundFence,
  type SurfaceInboundReceipt,
  type SurfaceInstallState,
  type SurfaceInstallStore,
  type SurfacePeopleKindStore,
  secretOwnerRef,
} from "@werft-ai/platform";
import {
  SlackApiError,
  type SlackConfigApi,
  type SlackInstallApi,
  type SlackInstallGrant,
} from "../slack-config-api.ts";
import type {
  SlackSourceMark,
  SlackSourceMarkStore,
} from "../slack-events-service.ts";

/** Token-shaped values are made per run, never written into a file. */
export function fakeSlackValue(prefix: string): string {
  return `${prefix}-${randomBytes(20).toString("hex")}`;
}

const STAMP = new Date("2026-10-23T00:00:00.000Z");

export function createMemorySecretStore() {
  const values = new Map<string, { value: string; summary: SecretSummary }>();
  const receipts: { id: string; purpose: string; last4: string }[] = [];
  const slotKey = (slot: SecretSlot) =>
    `${slot.workspaceId}|${secretOwnerRef(slot.owner)}|${slot.purpose}`;
  const write = (slot: SecretSlot, value: string, audit?: SecretAudit) => {
    const previous = values.get(slotKey(slot));
    const summary: SecretSummary = {
      last4: lastFour(value),
      secretVersion: (previous?.summary.secretVersion ?? 0) + 1,
      updatedAt: STAMP,
      updatedBy: audit
        ? { userId: audit.principal.actor?.userId ?? "", displayName: "Owner" }
        : null,
    };
    values.set(slotKey(slot), { value, summary });
    if (audit) {
      receipts.push({
        id: audit.receiptId,
        purpose: slot.purpose,
        last4: summary.last4,
      });
    }
    return summary;
  };
  const store: SecretStore = {
    describe: async (slot) => values.get(slotKey(slot))?.summary ?? null,
    get: async (slot) => values.get(slotKey(slot))?.value ?? null,
    put: async (slot, value, options) => ({
      outcome: "stored",
      summary: write(slot, value, options?.audit),
    }),
    delete: async (slot, options) => {
      const previous = values.get(slotKey(slot));
      if (!previous) return { outcome: "not_found" };
      values.delete(slotKey(slot));
      if (options?.audit) {
        receipts.push({
          id: options.audit.receiptId,
          purpose: slot.purpose,
          last4: previous.summary.last4,
        });
      }
      return { outcome: "deleted", last4: previous.summary.last4 };
    },
  };
  return { store, values, receipts, write, slotKey };
}

export type MemorySecrets = ReturnType<typeof createMemorySecretStore>;

type TokenMeta = {
  state: "active" | "needs_reentry";
  accessExpiresAt: Date | null;
  issuerUserId: string | null;
  issuerTeamId: string | null;
  lease: { id: string; until: Date } | null;
};

const configSlot = (workspaceId: string): SecretSlot => ({
  workspaceId,
  owner: { kind: "workspace" },
  purpose: "slack_config_token",
});

/** Sealed as one value, as the Postgres store does. */
export const encodeConfigTokenPair = (access: string, refresh: string) =>
  `${access}\n${refresh}`;

export function createMemoryConfigTokenStore(secrets: MemorySecrets) {
  const meta = new Map<string, TokenMeta>();
  /** Throw from `complete` this many more times. */
  const faults = { complete: 0 };
  const pair = (workspaceId: string) => {
    const raw = secrets.values.get(secrets.slotKey(configSlot(workspaceId)));
    if (!raw) return null;
    const [access_token = "", refresh_token = ""] = raw.value.split("\n");
    return { access_token, refresh_token };
  };
  const summaryOf = (workspaceId: string): ConfigTokenSummary => {
    const row = meta.get(workspaceId);
    const secret =
      secrets.values.get(secrets.slotKey(configSlot(workspaceId)))?.summary ??
      null;
    if (!row || (row.issuerUserId === null && secret === null)) {
      return { state: "unset", secret: null, expiresAt: null, issuer: null };
    }
    return {
      state: row.state,
      secret,
      expiresAt: row?.state === "active" ? row.accessExpiresAt : null,
      issuer:
        row?.state === "active" && row.issuerUserId && row.issuerTeamId
          ? { userId: row.issuerUserId, teamId: row.issuerTeamId }
          : null,
    };
  };
  const invalidate = (workspaceId: string) => {
    const row = meta.get(workspaceId);
    if (row) Object.assign(row, { state: "needs_reentry", lease: null });
    secrets.values.delete(secrets.slotKey(configSlot(workspaceId)));
  };

  const store: SurfaceConfigTokenStore = {
    async claim(workspaceId, clock) {
      const row = meta.get(workspaceId);
      if (!row) return { outcome: "not_set" };
      if (row.state === "needs_reentry") return { outcome: "needs_reentry" };
      const current = pair(workspaceId);
      if (!current) return { outcome: "not_set" };
      if (
        row.accessExpiresAt !== null &&
        row.issuerUserId !== null &&
        row.accessExpiresAt > clock.freshUntil
      ) {
        return {
          outcome: "fresh",
          accessToken: current.access_token,
          issuerUserId: row.issuerUserId,
        };
      }
      if (row.lease !== null) {
        if (row.lease.until > clock.now) {
          return { outcome: "busy", until: row.lease.until };
        }
        invalidate(workspaceId);
        return { outcome: "needs_reentry" };
      }
      row.lease = { id: crypto.randomUUID(), until: clock.leaseUntil };
      return {
        outcome: "claimed",
        leaseId: row.lease.id,
        refreshToken: current.refresh_token,
      };
    },
    async claimForReplace(workspaceId, clock) {
      const row = meta.get(workspaceId) ?? {
        state: "needs_reentry",
        accessExpiresAt: null,
        issuerUserId: null,
        issuerTeamId: null,
        lease: null,
      };
      meta.set(workspaceId, row);
      if (row.lease !== null && row.lease.until > clock.now) {
        return row.issuerUserId === null
          ? { outcome: "first_being_set" }
          : { outcome: "busy", until: row.lease.until };
      }
      row.lease = { id: crypto.randomUUID(), until: clock.leaseUntil };
      return { outcome: "claimed", leaseId: row.lease.id };
    },
    async complete(workspaceId, leaseId, rotated, audit) {
      if (faults.complete > 0) {
        faults.complete -= 1;
        throw new Error("injected write failure");
      }
      const row = meta.get(workspaceId);
      if (!row || row.lease?.id !== leaseId) return { outcome: "lease_lost" };
      const previous = row.issuerUserId;
      secrets.write(
        configSlot(workspaceId),
        encodeConfigTokenPair(rotated.accessToken, rotated.refreshToken),
        audit,
      );
      Object.assign(row, {
        state: "active",
        accessExpiresAt: rotated.expiresAt,
        issuerUserId: rotated.issuerUserId,
        issuerTeamId: rotated.issuerTeamId,
        lease: null,
      });
      return {
        outcome: "stored",
        summary: summaryOf(workspaceId),
        previousIssuerUserId:
          previous !== null && previous !== rotated.issuerUserId
            ? previous
            : null,
      };
    },
    async release(workspaceId, leaseId) {
      const row = meta.get(workspaceId);
      if (row?.lease?.id === leaseId) row.lease = null;
    },
    async invalidate(workspaceId, leaseId) {
      const row = meta.get(workspaceId);
      if (leaseId !== null && row?.lease?.id !== leaseId) return;
      invalidate(workspaceId);
    },
    async expireAccess(workspaceId, now) {
      const row = meta.get(workspaceId);
      if (row) row.accessExpiresAt = now;
    },
    describe: async (workspaceId) => summaryOf(workspaceId),
    async delete(workspaceId, audit) {
      meta.delete(workspaceId);
      return secrets.store.delete(configSlot(workspaceId), { audit });
    },
  };
  return { store, meta, faults, pair };
}

export function createMemorySlackAppStore(input: {
  secrets: MemorySecrets;
  agents: Map<
    string,
    SurfaceAppAgent & { workspaceId: string; active: boolean }
  >;
  /** Workspace names by id, for link apps. */
  workspaces?: Map<string, string>;
  /** Each agent's live install, by agent id. */
  installs?: Map<string, { teamId: string; botUserId: string }>;
  now?: () => Date;
}) {
  const clock = input.now ?? (() => new Date());
  const rows = new Map<string, Omit<SurfaceAppRecord, "secrets">>();
  const settings = new Map<
    string,
    Parameters<SurfaceAppStore["putSettings"]>[0]["settings"]
  >();
  const allowedBots = new Map<string, string[]>();
  /** `botTokenSealedElsewhere`: a stored bot token does not open, as under another master key. */
  const faults = {
    finishCreate: 0,
    botTokenSealedElsewhere: false,
    /** What reading the actor's right again under lock finds. */
    actorRefusal: null as "actor_inactive" | "outranked" | null,
  };
  /** Each delete's receipt, by id: its Slack cleanup once recorded. */
  const deleteReceipts = new Map<string, SlackAppCleanup | null>();
  /** What is left to do in Slack, by app; no `nextAt` waits for an owner. */
  const cleanups = new Map<
    string,
    { attempts: number; nextAt: Date | null; deleteRefused?: boolean }
  >();
  const LIVE = new Set(["creating", "created", "deleting"]);
  const PURPOSES: SlackAppSecretPurpose[] = [
    "slack_signing_secret",
    "slack_client_secret",
    "slack_bot_token",
  ];
  const slot = (row: { workspaceId: string; id: string }, purpose: string) =>
    ({
      workspaceId: row.workspaceId,
      owner: { kind: "slack_app", id: row.id },
      purpose,
    }) as SecretSlot;
  const record = (
    row: Omit<SurfaceAppRecord, "secrets">,
  ): SurfaceAppRecord => ({
    ...row,
    secrets: Object.fromEntries(
      PURPOSES.map((purpose) => [
        purpose,
        input.secrets.values.get(input.secrets.slotKey(slot(row, purpose)))
          ?.summary ?? null,
      ]),
    ) as SurfaceAppRecord["secrets"],
  });
  const live = (workspaceId: string, agentId: string) =>
    [...rows.values()].find(
      (row) =>
        row.workspaceId === workspaceId &&
        row.agentId === agentId &&
        LIVE.has(row.state),
    );
  const touch = (row: Omit<SurfaceAppRecord, "secrets">, patch: object) =>
    Object.assign(row, patch, { updatedAt: clock() });

  // As the table's own column, a check written later keeps the mark.
  const received = (row: Omit<SurfaceAppRecord, "secrets">) =>
    row.events?.last_received_at === undefined
      ? {}
      : { last_received_at: row.events.last_received_at };
  const store: SurfaceAppStore = {
    async setEvents(workspaceId, slackAppId, events) {
      const row = rows.get(slackAppId);
      if (row?.workspaceId === workspaceId)
        touch(row, {
          events: { ...events, url: row.events?.url ?? null, ...received(row) },
        });
    },
    async registerEventsUrl(workspaceId, slackAppId, url, checkedAt) {
      const row = rows.get(slackAppId);
      if (row?.workspaceId !== workspaceId || row.state !== "created") return;
      const events = row.events;
      const kept = events?.state === "verified";
      touch(row, {
        events: kept
          ? { ...events, url }
          : { state: "pending", checked_at: checkedAt, url, ...received(row) },
      });
    },
    async setEventsUnlessVerified(workspaceId, slackAppId, events) {
      const row = rows.get(slackAppId);
      if (
        row?.workspaceId === workspaceId &&
        row.state === "created" &&
        row.events?.state !== "verified"
      ) {
        touch(row, {
          events: { ...events, url: row.events?.url ?? null, ...received(row) },
        });
      }
    },
    async markEventsReceived(workspaceId, slackAppId, at) {
      const row = rows.get(slackAppId);
      if (row?.workspaceId !== workspaceId || row.state !== "created") return;
      const events = row.events ?? {
        state: "pending",
        checked_at: null,
        url: null,
      };
      const last = events.last_received_at;
      if (last !== undefined && Date.parse(last) >= at.getTime() - 60_000) {
        return;
      }
      row.events = { ...events, last_received_at: at.toISOString() };
    },
    async listAgentAppsForManifestCheck(only) {
      return [...rows.values()].flatMap((row) =>
        row.kind === "agent" &&
        row.state === "created" &&
        row.agentId &&
        (!only || input.agents.get(row.agentId)?.assistant)
          ? [
              {
                workspaceId: row.workspaceId,
                slackAppId: row.id,
                agentId: row.agentId,
              },
            ]
          : [],
      );
    },
    async claimManifestCheck({ workspaceId, slackAppId, at, staleBefore }) {
      const row = rows.get(slackAppId);
      if (row?.workspaceId !== workspaceId || row.state !== "created")
        return false;
      const last = row.manifestSync?.checked_at;
      if (last !== undefined && Date.parse(last) >= staleBefore.getTime())
        return false;
      row.manifestSync = {
        error: row.manifestSync?.error ?? null,
        checked_at: at.toISOString(),
      };
      return true;
    },
    async setManifestSync(workspaceId, slackAppId, sync) {
      const row = rows.get(slackAppId);
      if (row?.workspaceId !== workspaceId || row.state !== "created") return;
      row.manifestSync = {
        error: sync.error,
        checked_at: sync.checkedAt.toISOString(),
      };
    },
    async setBotScopes(workspaceId, slackAppId, scopes, tokenVersion) {
      const row = rows.get(slackAppId);
      if (row?.workspaceId !== workspaceId || row.state !== "created") return;
      const token = input.secrets.values.get(
        input.secrets.slotKey(slot(row, "slack_bot_token")),
      );
      if (token?.summary.secretVersion !== tokenVersion) return;
      row.botScopes = [...scopes];
    },
    async getSettings(workspaceId, agentId) {
      const agent = input.agents.get(agentId);
      if (agent?.workspaceId !== workspaceId) return null;
      return settings.get(agentId) ?? { mention_only: true };
    },
    async putSettings(change) {
      const agent = input.agents.get(change.agentId);
      if (agent?.workspaceId !== change.workspaceId) return "not_found";
      settings.set(change.agentId, change.settings);
      return "saved";
    },
    async getAllowedBots(workspaceId, agentId) {
      const agent = input.agents.get(agentId);
      if (agent?.workspaceId !== workspaceId) return null;
      const install = input.installs?.get(agentId) ?? null;
      return {
        allowedBotUserIds: [...(allowedBots.get(agentId) ?? [])],
        install,
        werftBotUserIds: [...(input.installs?.values() ?? [])]
          .filter((other) => other.teamId === install?.teamId)
          .map((other) => other.botUserId),
      };
    },
    async putAllowedBots(change) {
      const agent = input.agents.get(change.agentId);
      if (agent?.workspaceId !== change.workspaceId) return "not_found";
      const after = changedList(
        allowedBots.get(change.agentId) ?? [],
        change.change,
      );
      if (after === null) return "list_changed";
      allowedBots.set(change.agentId, after);
      return { allowedBotUserIds: after };
    },
    async beginAgentApp(begin) {
      const agent = input.agents.get(begin.agentId);
      if (!agent || agent.workspaceId !== begin.workspaceId) {
        return { outcome: "agent_not_found" };
      }
      const existing = live(begin.workspaceId, begin.agentId);
      if (existing?.state === "created" || existing?.state === "deleting") {
        return { outcome: "exists", app: record(existing) };
      }
      if (existing?.state === "creating") {
        const uncertain = existing.createdAt < begin.staleBefore;
        if (!(uncertain && begin.replaceUncertain)) {
          return { outcome: "creating", app: record(existing), uncertain };
        }
        touch(existing, { state: "abandoned" });
      }
      if (!agent.active) return { outcome: "agent_not_active" };
      const now = clock();
      const row = {
        id: begin.newId,
        workspaceId: begin.workspaceId,
        kind: "agent" as const,
        agentId: begin.agentId,
        // An agent whose switches nobody touched.
        featureSettings: [
          agent.assistant ? SLACK_ASSISTANT_SETTING : "channel_search",
        ],
        state: "creating" as const,
        appId: null,
        clientId: null,
        redirectUrl: begin.redirectUrl,
        createdByTokenUser: null,
        createdAt: now,
        updatedAt: now,
      };
      rows.set(row.id, row);
      return { outcome: "begun", app: record(row), agent };
    },
    async beginLinkApp(begin) {
      if (input.workspaces?.has(begin.workspaceId) !== true) {
        return { outcome: "workspace_not_found" };
      }
      const existing = [...rows.values()].find(
        (row) =>
          row.workspaceId === begin.workspaceId &&
          row.kind === "link" &&
          LIVE.has(row.state),
      );
      if (existing?.state === "created" || existing?.state === "deleting") {
        return { outcome: "exists", app: record(existing) };
      }
      if (existing?.state === "creating") {
        const uncertain = existing.createdAt < begin.staleBefore;
        if (!(uncertain && begin.replaceUncertain)) {
          return { outcome: "creating", app: record(existing), uncertain };
        }
        touch(existing, { state: "abandoned" });
      }
      const now = clock();
      const row = {
        id: begin.newId,
        workspaceId: begin.workspaceId,
        kind: "link" as const,
        agentId: null,
        state: "creating" as const,
        appId: null,
        clientId: null,
        redirectUrl: begin.redirectUrl,
        createdByTokenUser: null,
        createdAt: now,
        updatedAt: now,
      };
      rows.set(row.id, row);
      return { outcome: "begun", app: record(row) };
    },
    async finishCreate(finish) {
      if (faults.finishCreate > 0) {
        faults.finishCreate -= 1;
        throw new Error("injected write failure");
      }
      const row = rows.get(finish.slackAppId);
      if (!row) throw new Error("no such Slack app");
      input.secrets.write(
        slot(row, "slack_signing_secret"),
        finish.created.signingSecret,
      );
      input.secrets.write(
        slot(row, "slack_client_secret"),
        finish.created.clientSecret,
      );
      touch(row, {
        state: "created",
        appId: finish.created.appId,
        clientId: finish.created.clientId,
        createdByTokenUser: finish.tokenUserId,
      });
      return record(row);
    },
    async storeBotToken({ workspaceId, slackAppId, botToken, scopes }) {
      const row = rows.get(slackAppId);
      if (faults.actorRefusal) return { outcome: faults.actorRefusal };
      if (!row || row.workspaceId !== workspaceId || row.state !== "created") {
        return { outcome: "not_created" };
      }
      input.secrets.write(slot(row, "slack_bot_token"), botToken);
      touch(row, { botScopes: [...scopes] });
      return { outcome: "stored", app: record(row) };
    },
    async failCreate(_workspaceId, slackAppId) {
      const row = rows.get(slackAppId);
      if (row?.state === "creating") touch(row, { state: "failed" });
    },
    async find(workspaceId, slackAppId) {
      const row = rows.get(slackAppId);
      return row && row.workspaceId === workspaceId ? record(row) : null;
    },
    async findAgentApp(agentId) {
      const row = [...rows.values()].find(
        (candidate) =>
          candidate.kind === "agent" &&
          candidate.agentId === agentId &&
          candidate.state === "created",
      );
      return row ? record(row) : null;
    },
    async manifestAgent(workspaceId, agentId) {
      const agent = input.agents.get(agentId);
      if (!agent || agent.workspaceId !== workspaceId) return null;
      return {
        id: agent.id,
        name: agent.name,
        slug: agent.slug,
        role: agent.role,
        questions: agent.questions ?? null,
        ...(agent.assistant && { assistant: agent.assistant }),
      };
    },
    async findForAgent(workspaceId, agentId) {
      const row = live(workspaceId, agentId);
      return row ? record(row) : null;
    },
    // The fake has no identities: a stored bot token is what installed means.
    async findInstalledAgentApp(workspaceId) {
      const row = [...rows.values()]
        .filter(
          (candidate) =>
            candidate.workspaceId === workspaceId &&
            candidate.kind === "agent" &&
            candidate.state === "created" &&
            input.secrets.values.has(
              input.secrets.slotKey(slot(candidate, "slack_bot_token")),
            ),
        )
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
      return row ? record(row) : null;
    },
    async linkAppNaming(workspaceId) {
      const workspaceName = input.workspaces?.get(workspaceId);
      return workspaceName === undefined
        ? null
        : {
            workspaceName,
            workspaceSlug: workspaceName.toLowerCase(),
            language: "ko",
            shared: false,
          };
    },
    async listLinkAppsForManifestCheck() {
      return [...rows.values()].flatMap(({ kind, state, appId, ...row }) =>
        kind === "link" && state === "created" && appId !== null
          ? [{ workspaceId: row.workspaceId, slackAppId: row.id, appId }]
          : [],
      );
    },
    async linkAppClient(workspaceId) {
      const row = [...rows.values()].find(
        (candidate) =>
          candidate.workspaceId === workspaceId &&
          candidate.kind === "link" &&
          candidate.state === "created",
      );
      const clientSecret = row
        ? input.secrets.values.get(
            input.secrets.slotKey(slot(row, "slack_client_secret")),
          )?.value
        : undefined;
      return row && clientSecret !== undefined
        ? { app: record(row), clientSecret }
        : null;
    },
    async listMade(workspaceId) {
      // No identities here: a stored bot token stands for an install.
      const made = [...rows.values()]
        .filter(
          (row) =>
            row.workspaceId === workspaceId &&
            row.kind !== "manual" &&
            row.state !== "deleting" &&
            LIVE.has(row.state),
        )
        .map((row) => {
          const app = record(row);
          const agent = row.agentId ? input.agents.get(row.agentId) : undefined;
          return {
            app,
            agent: agent
              ? {
                  id: agent.id,
                  name: agent.name,
                  slug: agent.slug,
                  installed: app.secrets.slack_bot_token !== null,
                  deleted: false,
                }
              : null,
          };
        });
      return made.sort(
        (a, b) =>
          Number(a.app.kind === "agent") - Number(b.app.kind === "agent") ||
          (a.agent?.name ?? "").localeCompare(b.agent?.name ?? "") ||
          a.app.createdAt.getTime() - b.app.createdAt.getTime(),
      );
    },
    async lastTokenUser(workspaceId) {
      const made = [...rows.values()]
        .filter((row) => row.workspaceId === workspaceId)
        .filter((row) => row.createdByTokenUser !== null)
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
      return made[0]?.createdByTokenUser ?? null;
    },
    async listLeftInSlack(workspaceId) {
      return [...rows.values()]
        .filter(
          (row) =>
            row.workspaceId === workspaceId &&
            (row.state === "deleting" || cleanups.get(row.id)?.nextAt === null),
        )
        .map((row) => ({ app: record(row), agent: null }));
    },
    async deleteApp({ workspaceId, slackAppId }) {
      const row = rows.get(slackAppId);
      if (!row || row.workspaceId !== workspaceId) {
        return { outcome: "not_found" };
      }
      if (row.state === "creating") {
        return { outcome: "creating", app: record(row) };
      }
      if (row.state !== "created" && row.state !== "deleting") {
        return { outcome: "settled", app: record(row) };
      }
      drop(row, "slack_signing_secret");
      drop(row, "slack_client_secret");
      touch(row, { state: "deleted" });
      deleteReceipts.set(row.id, null);
      cleanups.set(row.id, { attempts: 0, nextAt: clock() });
      return {
        ...beginTry(row),
        outcome: "deleted",
        app: record(row),
        closed: {
          installations: 0,
          identities: 0,
          bindings: 0,
          outbox: 0,
          buffered: 0,
        },
        lastNotice: null,
      };
    },
    async recheckCleanup({ workspaceId, slackAppId }) {
      const row = rows.get(slackAppId);
      if (row?.workspaceId !== workspaceId) return { outcome: "not_found" };
      const cleanup = cleanups.get(row.id);
      const waits = cleanup?.nextAt === null;
      if (waits) cleanup.deleteRefused = false;
      return waits
        ? { outcome: "begun", app: record(row), tried: beginTry(row) }
        : { outcome: "settled", app: record(row) };
    },
    async bookUnkeptApp(_workspaceId, slackAppId, made) {
      const row = rows.get(slackAppId);
      if (!row) throw new Error("no such Slack app");
      if (row.appId === made.appId) return null;
      touch(row, {
        state: "abandoned",
        appId: made.appId,
        createdByTokenUser: made.maker,
      });
      cleanups.set(row.id, { attempts: 0, nextAt: clock() });
      return beginTry(row);
    },
    async claimCleanup() {
      const due = [...cleanups].find(
        ([, { nextAt }]) => nextAt !== null && nextAt <= clock(),
      );
      const row = due && rows.get(due[0]);
      return row ? beginTry(row) : null;
    },
    async settleCleanup(tried, { cleanup, tokenGone, deleteRefused, next }) {
      const kept = cleanups.get(tried.slackAppId);
      const row = rows.get(tried.slackAppId);
      if (!row || kept?.attempts !== tried.attempt) return false;
      kept.deleteRefused = deleteRefused;
      if (next === "done") cleanups.delete(row.id);
      else
        kept.nextAt =
          next === "admin" ? null : new Date(clock().getTime() + next.inMs);
      if (tokenGone || next === "done") drop(row, "slack_bot_token");
      deleteReceipts.set(row.id, cleanup);
      return true;
    },
  };

  function drop(
    row: { workspaceId: string; id: string },
    purpose: SlackAppSecretPurpose,
  ) {
    return input.secrets.values.delete(
      input.secrets.slotKey(slot(row, purpose)),
    );
  }

  function beginTry(row: Omit<SurfaceAppRecord, "secrets">) {
    const cleanup = cleanups.get(row.id);
    if (!cleanup || row.appId === null) throw new Error("nothing to clean up");
    cleanup.attempts += 1;
    cleanup.nextAt = new Date(clock().getTime() + 5 * 60_000);
    const botTokenUnreadable =
      faults.botTokenSealedElsewhere && drop(row, "slack_bot_token");
    return {
      botTokenUnreadable,
      deleteRefused: cleanup.deleteRefused ?? false,
      workspaceId: row.workspaceId,
      slackAppId: row.id,
      appId: row.appId,
      maker: row.createdByTokenUser,
      botToken:
        input.secrets.values.get(
          input.secrets.slotKey(slot(row, "slack_bot_token")),
        )?.value ?? null,
      attempt: cleanup.attempts,
    };
  }

  /** A row as a test needs it, e.g. a manual app. */
  function seed(row: Omit<SurfaceAppRecord, "secrets">) {
    rows.set(row.id, row);
  }
  return { store, rows, faults, seed, deleteReceipts, cleanups };
}

type Behaviour<T> = (() => Promise<T>) | undefined;

/**
 * A Slack that answers the App Configuration API from memory. Each refresh
 * token is single-use, as Slack's are believed to be.
 */
export function createFakeSlackConfigApi(options?: {
  userId?: string;
  teamId?: string;
  now?: () => Date;
  /** Slack app ids are unique everywhere; fakes sharing a database differ here. */
  appIdPrefix?: string;
}) {
  const now = options?.now ?? (() => new Date());
  const appIdPrefix = options?.appIdPrefix ?? "A0FAKE";
  const state = {
    userId: options?.userId ?? "U0ISSUER",
    teamId: options?.teamId ?? "T0FAKE",
    /** Refresh tokens Slack will take, each once. */
    refreshTokens: new Set<string>(),
    accessTokens: new Set<string>(),
    apps: new Map<string, { manifest: object; clientId: string }>(),
    calls: [] as { method: string; appId?: string }[],
    /** What apps.manifest.update answers, as when a scope was added. */
    permissionsUpdated: false,
    /** Replace one call's outcome, e.g. to throw a lost answer. */
    next: {} as {
      rotate?: Behaviour<RotatedConfigToken>;
      create?: Behaviour<CreatedSurfaceApp>;
      /** Runs before the update is kept. */
      update?: Behaviour<void>;
      delete?: Behaviour<void>;
      export?: Behaviour<void>;
      revoke?: Behaviour<void>;
    },
  };
  let appCounter = 0;
  const issueRefresh = () => {
    const refresh = fakeSlackValue("xoxe-1");
    state.refreshTokens.add(refresh);
    return refresh;
  };
  const requireAccess = (method: string, token: string) => {
    if (!state.accessTokens.has(token)) {
      throw new SlackApiError(method, "invalid_auth", true);
    }
  };

  /** Slack takes no menu items from an app without interactivity. */
  const checkManifest = (
    method: string,
    manifest: {
      features?: { shortcuts?: unknown[] };
      settings?: { interactivity?: { is_enabled?: boolean } };
    },
  ) => {
    const { features, settings } = manifest;
    if (!features?.shortcuts?.length || settings?.interactivity?.is_enabled)
      return;
    throw new SlackApiError(method, "invalid_manifest", true, {
      httpStatus: 200,
      details: ["/features/shortcuts: Shortcuts requires interactivity"],
    });
  };

  const api: SlackConfigApi & SlackInstallApi = {
    async rotateConfigToken(refreshToken) {
      state.calls.push({ method: "tooling.tokens.rotate" });
      const behaviour = state.next.rotate;
      if (behaviour) {
        state.next.rotate = undefined;
        return behaviour();
      }
      if (!state.refreshTokens.delete(refreshToken)) {
        throw new SlackApiError(
          "tooling.tokens.rotate",
          "invalid_refresh_token",
          true,
        );
      }
      const accessToken = fakeSlackValue("xoxe.xoxp-1");
      state.accessTokens.add(accessToken);
      return {
        accessToken,
        refreshToken: issueRefresh(),
        expiresAt: new Date(now().getTime() + 12 * 3600_000),
        issuerUserId: state.userId,
        issuerTeamId: state.teamId,
      };
    },
    async createApp(token, manifest) {
      state.calls.push({ method: "apps.manifest.create" });
      requireAccess("apps.manifest.create", token);
      const behaviour = state.next.create;
      if (behaviour) {
        state.next.create = undefined;
        return behaviour();
      }
      checkManifest("apps.manifest.create", manifest);
      appCounter += 1;
      const appId = `${appIdPrefix}${appCounter}`;
      const clientId = `1000.${appCounter}`;
      state.apps.set(appId, { manifest, clientId });
      return {
        appId,
        clientId,
        clientSecret: fakeSlackValue("client"),
        signingSecret: fakeSlackValue("signing"),
      };
    },
    async updateApp(token, appId, manifest) {
      state.calls.push({ method: "apps.manifest.update", appId });
      requireAccess("apps.manifest.update", token);
      const behaviour = state.next.update;
      if (behaviour) {
        state.next.update = undefined;
        await behaviour();
      }
      const app = state.apps.get(appId);
      if (!app) {
        throw new SlackApiError("apps.manifest.update", "app_not_found", true);
      }
      checkManifest("apps.manifest.update", manifest);
      app.manifest = manifest;
      return { permissionsUpdated: state.permissionsUpdated };
    },
    async deleteApp(token, appId) {
      state.calls.push({ method: "apps.manifest.delete", appId });
      requireAccess("apps.manifest.delete", token);
      const behaviour = state.next.delete;
      if (behaviour) {
        state.next.delete = undefined;
        return behaviour();
      }
      if (!state.apps.delete(appId)) {
        throw new SlackApiError("apps.manifest.delete", "app_not_found", true);
      }
    },
    async revokeBotToken() {
      state.calls.push({ method: "auth.revoke" });
      const behaviour = state.next.revoke;
      if (behaviour) {
        state.next.revoke = undefined;
        return behaviour();
      }
    },
    async exportApp(token, appId) {
      state.calls.push({ method: "apps.manifest.export", appId });
      requireAccess("apps.manifest.export", token);
      const behaviour = state.next.export;
      if (behaviour) {
        state.next.export = undefined;
        return behaviour();
      }
      const app = state.apps.get(appId);
      if (!app) {
        throw new SlackApiError("apps.manifest.export", "app_not_found", true);
      }
      return app.manifest;
    },
    async exchangeInstallCode(input) {
      state.calls.push({ method: "oauth.v2.access" });
      const pending = install.codes.get(input.code);
      install.codes.delete(input.code);
      const app = pending && state.apps.get(pending.appId);
      if (!pending || !app) {
        throw new SlackApiError("oauth.v2.access", "invalid_code", true);
      }
      if (
        input.clientId !== app.clientId ||
        input.redirectUri !== pending.redirectUri
      ) {
        throw new SlackApiError("oauth.v2.access", "bad_redirect_uri", true);
      }
      const behaviour = install.next.exchange;
      if (behaviour) {
        install.next.exchange = undefined;
        return behaviour();
      }
      const botToken = fakeSlackValue("xoxb");
      install.botTokens.set(botToken, pending.appId);
      const grant = install.grant({
        botToken,
        appId: pending.appId,
        teamId: state.teamId,
        enterpriseInstall: false,
        scopes: [...BOT_SCOPES],
      });
      install.tokenScopes.set(botToken, [...grant.scopes]);
      return grant;
    },
    async botScopes(botToken) {
      state.calls.push({ method: "auth.test" });
      if (!install.botTokens.has(botToken)) {
        throw new SlackApiError("auth.test", "invalid_auth", true);
      }
      return install.tokenScopes.get(botToken) ?? null;
    },
    async botIdentity(botToken) {
      state.calls.push({ method: "auth.test" });
      const appId = install.botTokens.get(botToken);
      if (appId === undefined) {
        throw new SlackApiError("auth.test", "invalid_auth", true);
      }
      state.calls.push({ method: "bots.info" });
      return { teamId: state.teamId, botUserId: `U${appId}BOT`, appId };
    },
  };

  const install = {
    codes: new Map<string, { appId: string; redirectUri: string }>(),
    /** Bot token to the app it was issued for. */
    botTokens: new Map<string, string>(),
    /** The scopes `auth.test` says each bot token holds; set to change them. */
    tokenScopes: new Map<string, string[]>(),
    /** Rewrites each grant before it is returned, e.g. to drop a scope. */
    grant: (grant: SlackInstallGrant) => grant,
    next: {} as { exchange?: Behaviour<SlackInstallGrant> },
  };

  /** Follows an authorize URL as an approving owner would. */
  function authorize(authorizeUrl: string) {
    const query = new URL(authorizeUrl).searchParams;
    const found = [...state.apps.entries()].find(
      ([, app]) => app.clientId === query.get("client_id"),
    );
    const redirectUri = query.get("redirect_uri");
    if (!found || !redirectUri) throw new Error("unknown app or no redirect");
    const code = fakeSlackValue("code");
    install.codes.set(code, { appId: found[0], redirectUri });
    return { code, state: query.get("state") ?? "" };
  }

  return { api, state, issueRefresh, install, authorize };
}

/** Install links and installs, as the Postgres store keeps them. */
export function createMemorySlackInstallStore(
  options: { now?: () => Date } = {},
) {
  const now = options.now ?? (() => new Date());
  const states = new Map<string, SurfaceInstallState>();
  const installations = new Map<
    string,
    {
      id: string;
      workspaceId: string;
      status: "pending" | "verified" | "revoked";
      botUserId: string | null;
      verifiedAt: Date | null;
    }
  >();
  const hex = (hash: Uint8Array) => Buffer.from(hash).toString("hex");
  const store: SurfaceInstallStore = {
    async issueState(stateHash, state, now) {
      for (const [key, row] of states) {
        if (row.expiresAt < now) states.delete(key);
      }
      states.set(hex(stateHash), state);
    },
    async consumeState(stateHash) {
      const row = states.get(hex(stateHash)) ?? null;
      states.delete(hex(stateHash));
      return row;
    },
    async recordInstallation(input) {
      const key = `${input.appId}|${input.teamId}`;
      const existing = installations.get(key);
      if (existing && existing.workspaceId !== input.workspaceId) {
        return { outcome: "workspace_conflict" };
      }
      const row = existing ?? {
        id: crypto.randomUUID(),
        workspaceId: input.workspaceId,
        status: "pending" as const,
        botUserId: null,
        verifiedAt: null,
      };
      Object.assign(row, {
        status: "verified",
        botUserId: input.botUserId,
        verifiedAt: now(),
      });
      installations.set(key, row);
      return { outcome: "verified", installationId: row.id };
    },
    async revokeInstallation(key, sentAt) {
      const row = installations.get(`${key.appId}|${key.teamId}`);
      if (!row) return "not_found";
      if (
        sentAt &&
        row.verifiedAt &&
        row.verifiedAt.getTime() >= sentAt.getTime() + 1000
      ) {
        return "superseded";
      }
      row.status = "revoked";
      return "revoked";
    },
  };
  return { store, states, installations };
}

/** Starts approvals as the Postgres store does; `started` keeps each one. */
export function createMemorySlackAppApprovalStarts(
  apps: ReturnType<typeof createMemorySlackAppStore>,
  installs: ReturnType<typeof createMemorySlackInstallStore>,
) {
  type Start = SurfaceAppApprovalStore["startApproval"];
  const started: Parameters<Start>[0][] = [];
  const startApproval: Start = async (input) => {
    if (apps.faults.actorRefusal) return apps.faults.actorRefusal;
    if (apps.rows.get(input.state.slackAppId)?.state !== "created") {
      return "not_created";
    }
    await installs.store.issueState(input.stateHash, input.state, input.now);
    started.push(input);
    return "started";
  };
  return { startApproval, started };
}

/**
 * Links agents to installs the way the Postgres store does, minus the
 * caller's role re-read; the other methods are not needed by its users.
 */
export function createMemoryAgentIdentityStore(
  installations: ReturnType<
    typeof createMemorySlackInstallStore
  >["installations"],
) {
  const identities: AgentIdentityRecord[] = [];
  /** Agents archived since the caller's right was checked. */
  const archived = new Set<string>();
  /** Other Slack bots each agent answers, by agent id. */
  const allowedBots = new Map<string, string[]>();
  const receipts: { id: string; identityId: string }[] = [];
  const unused = async (): Promise<never> => {
    throw new Error("not in the memory agent identity store");
  };
  const store: AgentIdentityStore = {
    async link(input) {
      if (archived.has(input.agentId)) return { outcome: "agent_not_found" };
      const installation = installations.get(
        `${input.key.appId}|${input.key.teamId}`,
      );
      if (
        !installation ||
        installation.workspaceId !== input.workspaceId ||
        installation.status !== "verified" ||
        installation.botUserId === null
      ) {
        return { outcome: "not_installed" };
      }
      const holder = identities.find(
        (identity) =>
          identity.installationId === installation.id &&
          identity.status === "active",
      );
      if (holder) {
        return holder.agentId === input.agentId
          ? { outcome: "exists", identity: holder }
          : { outcome: "taken" };
      }
      const identity: AgentIdentityRecord = {
        id: crypto.randomUUID(),
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        provider: "slack_bot",
        installationId: installation.id,
        appId: input.key.appId,
        teamId: input.key.teamId,
        externalPrincipalId: installation.botUserId,
        credentialRef: input.credentialRef,
        status: "active",
        revision: 1,
        createdBy: input.principal.actor?.userId ?? null,
        createdAt: STAMP,
        revokedAt: null,
      };
      identities.push(identity);
      const receiptId = crypto.randomUUID();
      receipts.push({ id: receiptId, identityId: identity.id });
      return { outcome: "linked", identity, receiptId };
    },
    revoke: unused,
    list: unused,
    // The Postgres store's checks, in its order.
    async resolveSlackEvent(key) {
      const installation = installations.get(`${key.appId}|${key.teamId}`);
      if (!installation) return { status: "dropped", reason: "not_installed" };
      if (installation.status === "revoked") {
        return { status: "dropped", reason: "installation_revoked" };
      }
      if (installation.status !== "verified") {
        return { status: "dropped", reason: "installation_unverified" };
      }
      const identity =
        identities.find(
          (row) =>
            row.installationId === installation.id && row.status === "active",
        ) ??
        [...identities]
          .reverse()
          .find((row) => row.installationId === installation.id);
      if (!identity) return { status: "dropped", reason: "unidentified" };
      if (identity.status !== "active") {
        return { status: "dropped", reason: "identity_revoked" };
      }
      if (identity.externalPrincipalId !== installation.botUserId) {
        return { status: "dropped", reason: "bot_mismatch" };
      }
      if (archived.has(identity.agentId)) {
        return { status: "dropped", reason: "agent_archived" };
      }
      return {
        status: "resolved",
        workspaceId: identity.workspaceId,
        agentId: identity.agentId,
        identity: { id: identity.id, revision: identity.revision },
        installationId: installation.id,
        botUserId: identity.externalPrincipalId,
        credentialRef: identity.credentialRef,
        allowedBotUserIds: allowedBots.get(identity.agentId) ?? [],
        werftBotUserIds: [...installations]
          .filter(([at]) => at.endsWith(`|${key.teamId}`))
          .flatMap(([, row]) =>
            row.botUserId === null ? [] : [row.botUserId],
          ),
      };
    },
  };
  return { store, identities, receipts, archived, allowedBots };
}

type MemoryInboundRow = SurfaceInboundEventInput & {
  id: string;
  state: SlackInboundEventStatus;
  claimToken: string | null;
  leaseExpiresAt: number | null;
  attempts: number;
  nextAttemptAt: number | null;
  dropped?: SlackInboundDropReason;
};

/**
 * Keyed by `app|event`, like the table. The claim side is a lease on
 * `now()`, in arrival order, one event per channel at a time as the table's
 * claim hands them out; the PostgreSQL store's own tests hold the table's
 * order.
 */
export function createMemorySlackInboundEventStore(
  options: {
    now?: () => number;
    installationStatus?: () => SurfaceInboundClaim["installationStatus"];
  } = {},
) {
  const now = options.now ?? Date.now;
  const rows = new Map<string, SurfaceInboundEventInput>();
  const lease = new Map<string, MemoryInboundRow>();
  const calls = { seen: 0, record: 0 };
  /** What each completion took, in order. */
  const inputs: SurfaceInboundReceipt[] = [];
  const faults = { record: 0 };
  const held = (fence: SurfaceInboundFence) => {
    const row = [...lease.values()].find((r) => r.id === fence.id);
    return row !== undefined &&
      row.claimToken === fence.claimToken &&
      (row.leaseExpiresAt ?? 0) > now()
      ? row
      : undefined;
  };
  const release = (row: MemoryInboundRow, state: SlackInboundEventStatus) => {
    row.state = state;
    row.claimToken = null;
    row.leaseExpiresAt = null;
  };
  const store: SurfaceInboundEventStore = {
    async seen(appId, eventId) {
      calls.seen += 1;
      return rows.has(`${appId}|${eventId}`);
    },
    async record(event) {
      calls.record += 1;
      if (faults.record > 0) {
        faults.record -= 1;
        throw new Error("inbox write failed");
      }
      const key = `${event.appId}|${event.eventId}`;
      if (rows.has(key)) return "duplicate";
      rows.set(key, event);
      lease.set(key, {
        ...event,
        id: crypto.randomUUID(),
        state: event.status,
        claimToken: null,
        leaseExpiresAt: null,
        attempts: 0,
        nextAttemptAt: null,
      });
      return "recorded";
    },
    async claim({ limit, leaseMs, maxAttempts }) {
      const out: SurfaceInboundClaim[] = [];
      const waiting = (row: MemoryInboundRow) =>
        row.state === "received" && row.status !== "dropped";
      const leased = (row: MemoryInboundRow) =>
        row.claimToken !== null && (row.leaseExpiresAt ?? 0) > now();
      for (const row of lease.values()) {
        if (waiting(row) && !leased(row) && row.attempts >= maxAttempts) {
          release(row, "failed");
        }
      }
      const laneOf = (row: MemoryInboundRow) => {
        const payload = row.status === "dropped" ? null : row.payload;
        const channel = (payload?.event as { channel?: unknown } | undefined)
          ?.channel;
        const id =
          typeof channel === "string"
            ? channel
            : (channel as { id?: unknown } | undefined)?.id;
        return typeof id === "string" && id !== ""
          ? `${row.slackAppId}:${id}`
          : null;
      };
      const backingOff = (row: MemoryInboundRow) =>
        !leased(row) && row.nextAttemptAt !== null && row.nextAttemptAt > now();
      // A channel with an event in flight, or one ahead in line, waits.
      const taken = new Set(
        [...lease.values()].filter((r) => waiting(r) && leased(r)).map(laneOf),
      );
      // A thread whose row waits out its backoff steps aside from there on;
      // the rest of its channel, channel events included, goes on.
      const asideThreads = new Set<string>();
      for (const row of lease.values()) {
        if (out.length >= limit) break;
        if (row.state !== "received" || row.status === "dropped") continue;
        const lane = laneOf(row);
        if (lane !== null) {
          if (taken.has(lane)) continue;
          const thread = row.conversationKey;
          if (
            thread !== null &&
            (asideThreads.has(thread) || backingOff(row))
          ) {
            asideThreads.add(thread);
            continue;
          }
          taken.add(lane);
        }
        if (leased(row)) continue;
        if (row.nextAttemptAt !== null && row.nextAttemptAt > now()) continue;
        row.claimToken = crypto.randomUUID();
        row.leaseExpiresAt = now() + leaseMs;
        row.attempts += 1;
        out.push({
          id: row.id,
          claimToken: row.claimToken,
          attempts: row.attempts,
          workspaceId: row.workspaceId,
          agentId: row.agentId,
          slackAppId: row.slackAppId,
          teamId: row.teamId,
          appId: row.appId,
          eventId: row.eventId,
          eventType: row.eventType,
          eventSubtype: row.eventSubtype,
          eventTime: row.eventTime,
          conversationKey: row.conversationKey,
          // A row recorded without its payload is processed, never claimed.
          payload: row.payload ?? {},
          installationStatus: options.installationStatus?.() ?? "verified",
          traceContext: row.traceContext ?? null,
        });
      }
      return out;
    },
    async renew(fence, leaseMs) {
      const row = held(fence);
      if (row === undefined) return null;
      row.leaseExpiresAt = now() + leaseMs;
      return {
        installationStatus: options.installationStatus?.() ?? "verified",
      };
    },
    async complete(fence, input) {
      const row = held(fence);
      if (row) {
        release(row, "processed");
        if (input) inputs.push(input);
      }
      return row !== undefined;
    },
    async drop(fence, reason) {
      const row = held(fence);
      if (row) {
        release(row, "dropped");
        row.dropped = reason;
      }
      return row !== undefined;
    },
    async fail(fence, { retryInMs, maxAttempts }) {
      const row = held(fence);
      if (row === undefined) return "lost";
      const spent = row.attempts >= maxAttempts;
      release(row, spent ? "failed" : "received");
      row.nextAttemptAt = spent ? null : now() + retryInMs;
      return spent ? "failed" : "retry";
    },
    // Ends the fenced row alone; no line is kept here.
    async expire(fence) {
      const row = held(fence);
      if (row === undefined) return false;
      release(row, "processed");
      return true;
    },
    async defer(fence, { retryInMs }) {
      const row = held(fence);
      if (row === undefined) return false;
      release(row, "received");
      row.attempts = Math.max(row.attempts - 1, 0);
      row.nextAttemptAt = now() + retryInMs;
      return true;
    },
    // A memory inbox carries nothing: each reply is its own turn.
    async followers() {
      return [];
    },
  };
  return { store, rows, lease, calls, faults, inputs };
}

/** Keyed by `workspace|team|channel|ts`, like the tables' primary keys. */
export function createMemorySlackSourceMarkStore() {
  const deleted = new Map<string, SlackSourceMark>();
  const edited = new Map<string, SlackSourceMark>();
  /** The text each edit handed over for the judgment buffer, in order. */
  const editedBodies: string[] = [];
  /** The text each edit handed over for a message still to come, in order. */
  const editedOriginals: NonNullable<
    Parameters<SlackSourceMarkStore["markEdited"]>[2]
  >[] = [];
  /** The text each edit handed over for the agent's turn, in order. */
  const editedInputs: { by: string | null; text: string | null }[] = [];
  const droppedFiles: string[] = [];
  const keyOf = (mark: SlackSourceMark) =>
    [mark.workspaceId, mark.teamId, mark.channelId, mark.ts].join("|");
  const store: SlackSourceMarkStore = {
    async markDeleted(mark) {
      const key = keyOf(mark);
      edited.delete(key);
      if (deleted.has(key)) return "duplicate";
      deleted.set(key, mark);
      return "recorded";
    },
    async markEdited(mark, body, original, input) {
      const key = keyOf(mark);
      if (deleted.has(key)) return "deleted";
      if (input !== undefined) {
        editedInputs.push({ by: input.by, text: input.text });
      }
      if (original !== undefined) editedOriginals.push(original);
      if (body !== undefined) editedBodies.push(body);
      const before = edited.get(key);
      edited.set(
        key,
        before !== undefined && before.at > mark.at ? before : mark,
      );
      return "recorded";
    },
    async dropFile({ fileId }) {
      droppedFiles.push(fileId);
    },
  };
  return {
    store,
    deleted,
    edited,
    editedBodies,
    editedOriginals,
    editedInputs,
    droppedFiles,
  };
}

/**
 * The people kinds table's rules, in memory: an older word never replaces a
 * newer one, within a second a guest or external wins, an event is kept
 * before any whole read too, and a read older than the max age is not kept.
 * `calls` counts every call that writes.
 */
export function createMemorySlackPeopleKindStore(clock: () => number) {
  const people = new Map<
    string,
    Map<string, { kind: SlackUserKind; seenAt: number }>
  >();
  const reads = new Map<string, number>();
  const calls = { applyChange: 0, rememberRead: 0 };
  const put = (
    installationId: string,
    slackUserId: string,
    kind: SlackUserKind,
    seenAt: number,
  ) => {
    const known = people.get(installationId) ?? new Map();
    people.set(installationId, known);
    const held = known.get(slackUserId);
    const wins =
      held === undefined ||
      ((held.kind === "member") === (kind === "member")
        ? held.seenAt < seenAt
        : kind === "member"
          ? held.seenAt + 1_000 < seenAt
          : seenAt + 1_000 >= held.seenAt);
    if (wins) known.set(slackUserId, { kind, seenAt });
  };
  const store: SurfacePeopleKindStore = {
    async kindsOf(installationId, slackUserIds) {
      const known = people.get(installationId);
      const kinds = new Map<string, SlackUserKind>();
      for (const id of slackUserIds) {
        const held = known?.get(id);
        if (held !== undefined) kinds.set(id, held.kind);
      }
      const readAt = reads.get(installationId);
      return {
        readAt: readAt === undefined ? null : new Date(readAt),
        checkedAt: new Date(clock()),
        kinds,
      };
    },
    async rememberRead(installationId, listed, startedAt) {
      calls.rememberRead += 1;
      const at = startedAt.getTime();
      if (at <= clock() - SLACK_PEOPLE_KINDS_MAX_AGE_MS) return "stale";
      for (const person of listed) {
        put(installationId, person.slackUserId, person.kind, at);
      }
      reads.set(installationId, Math.max(reads.get(installationId) ?? 0, at));
      return "kept";
    },
    async applyChange(input) {
      calls.applyChange += 1;
      put(
        input.installationId,
        input.slackUserId,
        input.kind,
        input.seenAt.getTime(),
      );
    },
  };
  return { store, people, reads, calls };
}
