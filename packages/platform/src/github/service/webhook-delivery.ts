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

/**
 * GitHub App deliveries. A delivery is accepted only when one stored webhook
 * secret of the App it names verifies its signature; nothing acts on an
 * accepted delivery yet, so the body is never read.
 */
export function createGitHubWebhookDeliveries(deps: {
  /** The connections of App `appId` with a webhook secret stored. */
  webhookSecrets: (appId: number) => Promise<GitHubWebhookSecret[]>;
}) {
  return {
    async receive(
      input: GitHubWebhookDelivery,
    ): Promise<"unauthorized" | "accepted"> {
      const appId = Number(input.appId);
      if (!Number.isSafeInteger(appId) || appId <= 0) return "unauthorized";
      const signature = input.signature;
      if (signature === null) return "unauthorized";
      const secrets = await deps.webhookSecrets(appId);
      return secrets.some((one) =>
        githubSignatureMatches(one.secret, input.body, signature),
      )
        ? "accepted"
        : "unauthorized";
    },
  };
}

export type GitHubWebhookDeliveries = ReturnType<
  typeof createGitHubWebhookDeliveries
>;
