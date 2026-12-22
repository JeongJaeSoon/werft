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
  repository?: { id?: unknown } | null;
  installation?: { id?: unknown } | null;
};

export type GitHubWebhookAdmission =
  | { ok: true }
  | { ok: false; retryAfter: number };

/** The counters a delivery meets: the secret read of an unknown App, then the delivery itself. */
export type GitHubWebhookGate = {
  lookup(): GitHubWebhookAdmission;
  admit(appId: string): Promise<GitHubWebhookAdmission>;
};

export type GitHubWebhookOutcome =
  | "unauthorized"
  | "accepted"
  | { kind: "rate_limited"; retryAfter: number };

const SIGNATURE_SHAPE = /^sha256=[0-9a-f]{64}$/;

/**
 * GitHub App deliveries. A delivery is accepted only when one stored webhook
 * secret of the App it names verifies its signature, and only then is it
 * counted and its body read: a push hands on which repository and ref it
 * names. A forged delivery takes no one's room; the secret read an App this
 * process has not found causes is counted instead, so such a flood is capped
 * and never refuses a real App.
 */
export function createGitHubWebhookDeliveries(deps: {
  /** The connections of App `appId` with a webhook secret stored. */
  webhookSecrets: (appId: number) => Promise<GitHubWebhookSecret[]>;
  pushed: (push: GitHubPush) => Promise<void>;
  installationChanged?: (change: GitHubInstallationChange) => void;
  gate: GitHubWebhookGate;
}) {
  const known = new Set<number>();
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
      if (verified.length === 0) return "unauthorized";
      const admitted = await deps.gate.admit(String(appId));
      if (!admitted.ok) {
        return { kind: "rate_limited", retryAfter: admitted.retryAfter };
      }
      if (input.event !== "push" && input.event !== "installation")
        return "accepted";
      let payload: DeliveryPayload | null;
      try {
        payload = JSON.parse(new TextDecoder().decode(input.body));
      } catch {
        return "accepted";
      }
      const installationId = positive(payload?.installation?.id);
      if (installationId === null) return "accepted";
      const connectionIds = verified.map((one) => one.connectionId);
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
        return "accepted";
      }
      const repositoryId = positive(payload?.repository?.id);
      const ref = payload?.ref;
      if (repositoryId === null || typeof ref !== "string") return "accepted";
      await deps.pushed({
        installationId,
        repositoryId,
        ref,
        connectionIds,
        deliveryId: input.deliveryId,
      });
      return "accepted";
    },
  };
}

export type GitHubWebhookDeliveries = ReturnType<
  typeof createGitHubWebhookDeliveries
>;
