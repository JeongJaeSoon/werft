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

function pushOf(
  body: Uint8Array,
): Pick<GitHubPush, "installationId" | "repositoryId" | "ref"> | null {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
  const push = (json ?? {}) as {
    ref?: unknown;
    repository?: { id?: unknown } | null;
    installation?: { id?: unknown } | null;
  };
  const installationId = positive(push.installation?.id);
  const repositoryId = positive(push.repository?.id);
  if (
    installationId === null ||
    repositoryId === null ||
    typeof push.ref !== "string"
  ) {
    return null;
  }
  return { installationId, repositoryId, ref: push.ref };
}

/**
 * GitHub App deliveries. A delivery is accepted only when one stored webhook
 * secret of the App it names verifies its signature, and only then is the
 * body read: a push hands on which repository and ref it names.
 */
export function createGitHubWebhookDeliveries(deps: {
  /** The connections of App `appId` with a webhook secret stored. */
  webhookSecrets: (appId: number) => Promise<GitHubWebhookSecret[]>;
  pushed: (push: GitHubPush) => Promise<void>;
}) {
  return {
    async receive(
      input: GitHubWebhookDelivery,
    ): Promise<"unauthorized" | "accepted"> {
      const appId = Number(input.appId);
      if (!Number.isSafeInteger(appId) || appId <= 0) return "unauthorized";
      const signature = input.signature;
      if (signature === null) return "unauthorized";
      const verified = (await deps.webhookSecrets(appId)).filter((one) =>
        githubSignatureMatches(one.secret, input.body, signature),
      );
      if (verified.length === 0) return "unauthorized";
      if (input.event !== "push") return "accepted";
      const push = pushOf(input.body);
      if (push === null) return "accepted";
      await deps.pushed({
        ...push,
        connectionIds: verified.map((one) => one.connectionId),
        deliveryId: input.deliveryId,
      });
      return "accepted";
    },
  };
}

export type GitHubWebhookDeliveries = ReturnType<
  typeof createGitHubWebhookDeliveries
>;
