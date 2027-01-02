import {
  createGitHubWebhookDeliveries,
  type GitHubPush,
} from "@werft-ai/platform";
import { githubWebhookGateOf } from "../api/rate-limit.ts";

type Deps = Omit<
  Parameters<typeof createGitHubWebhookDeliveries>[0],
  "gate" | "pushed" | "logFailed"
> & {
  /** Absent where no skill repository is kept: then a push wakes nothing. */
  skillRepositories?:
    | { pushed(push: Omit<GitHubPush, "deliveryId">): Promise<number> }
    | undefined;
  environments: {
    pushed(push: Pick<GitHubPush, "ref" | "repositoryId">): Promise<number>;
  };
  logger: Record<
    "info" | "warn",
    (message: string, fields?: Readonly<Record<string, unknown>>) => void
  >;
};

export const wireGitHubWebhook = ({
  skillRepositories,
  environments,
  logger,
  ...deps
}: Deps) =>
  createGitHubWebhookDeliveries({
    ...deps,
    gate: githubWebhookGateOf(),
    pushed: async ({ deliveryId, ...push }) => {
      await environments.pushed(push);
      if (skillRepositories === undefined) return;
      const woken = await skillRepositories.pushed(push);
      logger.info("A GitHub push woke skill repository checks", {
        delivery_id: deliveryId,
        installation_id: push.installationId,
        repository_id: push.repositoryId,
        ref: push.ref,
        woken,
      });
    },
    logFailed: (error) =>
      logger.warn("A GitHub webhook delivery was not logged", {
        error: String(error),
      }),
  });
