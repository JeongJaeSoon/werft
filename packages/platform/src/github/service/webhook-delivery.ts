import type { GitHubWebhookFailure } from "@werft-ai/contracts";
import {
  type GitHubPullRequestSignal,
  pullRequestSignalOf,
  wordsWrittenIn,
} from "./pull-request-signal.ts";
import { githubSignatureMatches } from "./webhook-signature.ts";

/** A connection that may receive webhooks, with its stored secret. */
export type GitHubWebhookSecret = {
  workspaceId: string;
  connectionId: string;
  secret: string;
};

export type GitHubWebhookDelivery = {
  /** `X-GitHub-Hook-Installation-Target-ID`: the App the delivery names. */
  appId: string | null;
  event: string | null;
  deliveryId: string | null;
  signature: string | null;
  body: Uint8Array;
};

/** A push whose signature the stored secret of `connectionIds` verified. */
export type GitHubPush = {
  connectionIds: string[];
  installationId: number;
  repositoryId: number;
  ref: string;
  deliveryId: string | null;
};

const positive = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : null;

type InstallationAction = "suspend" | "unsuspend" | "deleted";

export type GitHubInstallationChange = {
  connectionIds: string[];
  appId: number;
  installationId: number;
  action: InstallationAction;
};

type DeliveryPayload = {
  action?: unknown;
  ref?: unknown;
  repository?: { id?: unknown; full_name?: unknown } | null;
  installation?: { id?: unknown } | null;
};

/** What is kept of the deliveries, for the console. */
export type GitHubWebhookLog = {
  /** A delivery the secrets of `connections` verified, once it is handled. */
  received(delivery: {
    connections: Array<{ workspaceId: string; connectionId: string }>;
    event: string | null;
    repository: string | null;
    failure: GitHubWebhookFailure | null;
  }): Promise<void>;
  /** A signature none of these connections' secrets verified. */
  mismatched(connectionIds: string[]): Promise<void>;
};

export type GitHubWebhookAdmission =
  | { ok: true }
  | { ok: false; retryAfter: number };

/** The counter of the secret reads that Apps not known yet cause. */
export type GitHubWebhookGate = {
  lookup(): GitHubWebhookAdmission;
};

export type GitHubWebhookOutcome =
  | "unauthorized"
  | "accepted"
  | { kind: "rate_limited"; retryAfter: number };

const SIGNATURE_SHAPE = /^sha256=[0-9a-f]{64}$/;
const EVENT_SHAPE = /^[a-z_]{1,64}$/;
const REPOSITORY_SHAPE = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;

const matching = (value: unknown, shape: RegExp): string | null =>
  typeof value === "string" && shape.test(value) ? value : null;

/**
 * GitHub App deliveries. A delivery is accepted only when one stored webhook
 * secret of the App it names verifies its signature, and only then is its
 * body read: a push hands on which repository and ref it names, and what may
 * be new on a pull request that it is. One that is verified is never refused,
 * however many come: GitHub sends none again. The secret read an App this
 * process has not found causes is counted, so a forged flood is capped and
 * never refuses a real App. What came of it is logged for the console; a log
 * that cannot be written changes no answer.
 */
export function createGitHubWebhookDeliveries(deps: {
  /** The connections of App `appId` with a webhook secret stored. */
  webhookSecrets: (appId: number) => Promise<GitHubWebhookSecret[]>;
  pushed: (push: GitHubPush) => Promise<void>;
  /** `workspaceIds`: those whose connection verified the delivery. */
  pullRequestSignalled: (
    signal: GitHubPullRequestSignal & { workspaceIds: string[] },
  ) => Promise<void>;
  /** Someone wrote on an issue or a pull request of the repository. */
  wordsWritten: (
    workspaceIds: string[],
    githubRepositoryId: number,
  ) => Promise<void>;
  installationChanged?: (change: GitHubInstallationChange) => void;
  gate: GitHubWebhookGate;
  log: GitHubWebhookLog;
  logFailed: (error: unknown) => void;
}) {
  const known = new Set<number>();

  /** Hands on what a verified delivery says. */
  const handle = async (
    input: GitHubWebhookDelivery,
    appId: number,
    verified: GitHubWebhookSecret[],
    payload: DeliveryPayload | null,
  ): Promise<void> => {
    const connectionIds = verified.map((one) => one.connectionId);
    const workspaceIds = verified.map((one) => one.workspaceId);
    const installationId = positive(payload?.installation?.id);
    if (installationId === null) return;
    if (input.event === "installation") {
      const action = payload?.action;
      if (
        action === "suspend" ||
        action === "unsuspend" ||
        action === "deleted"
      ) {
        deps.installationChanged?.({
          appId,
          installationId,
          action,
          connectionIds,
        });
      }
      return;
    }
    const written = wordsWrittenIn(input.event, payload);
    if (written !== null) await deps.wordsWritten(workspaceIds, written);
    const signal = pullRequestSignalOf(input.event, payload);
    if (signal !== null) {
      await deps.pullRequestSignalled({ ...signal, workspaceIds });
      return;
    }
    const repositoryId = positive(payload?.repository?.id);
    const ref = payload?.ref;
    if (
      input.event !== "push" ||
      repositoryId === null ||
      typeof ref !== "string"
    ) {
      return;
    }
    await deps.pushed({
      installationId,
      repositoryId,
      ref,
      connectionIds,
      deliveryId: input.deliveryId,
    });
  };

  return {
    async receive(input: GitHubWebhookDelivery): Promise<GitHubWebhookOutcome> {
      const appId = Number(input.appId);
      if (!Number.isSafeInteger(appId) || appId <= 0) return "unauthorized";
      const signature = input.signature;
      if (signature === null || !SIGNATURE_SHAPE.test(signature)) {
        return "unauthorized";
      }
      if (!known.has(appId)) {
        const lookup = deps.gate.lookup();
        if (!lookup.ok) {
          return { kind: "rate_limited", retryAfter: lookup.retryAfter };
        }
      }
      const secrets = await deps.webhookSecrets(appId);
      if (secrets.length === 0) known.delete(appId);
      else known.add(appId);
      const verified = secrets.filter((one) =>
        githubSignatureMatches(one.secret, input.body, signature),
      );
      if (verified.length === 0) {
        // Not awaited: the answer takes as long for an App nobody connected.
        if (secrets.length > 0) {
          deps.log
            .mismatched(secrets.map((one) => one.connectionId))
            .catch(deps.logFailed);
        }
        return "unauthorized";
      }
      const logged = (
        failure: GitHubWebhookFailure | null,
        payload: DeliveryPayload | null = null,
      ) =>
        deps.log
          .received({
            connections: verified.map(({ workspaceId, connectionId }) => ({
              workspaceId,
              connectionId,
            })),
            event: matching(input.event, EVENT_SHAPE),
            repository: matching(
              payload?.repository?.full_name,
              REPOSITORY_SHAPE,
            ),
            failure,
          })
          .catch(deps.logFailed);
      let payload: DeliveryPayload | null;
      try {
        payload = JSON.parse(new TextDecoder().decode(input.body));
      } catch {
        await logged("body_unreadable");
        return "accepted";
      }
      try {
        await handle(input, appId, verified, payload);
      } catch (error) {
        await logged("processing_failed", payload);
        throw error;
      }
      await logged(null, payload);
      return "accepted";
    },
  };
}

export type GitHubWebhookDeliveries = ReturnType<
  typeof createGitHubWebhookDeliveries
>;
