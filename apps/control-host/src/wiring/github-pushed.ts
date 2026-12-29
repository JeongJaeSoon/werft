import type { StructuredLogger } from "@werft-ai/observability";
import type {
  createGitHubWebhookDeliveries,
  createSkillRepositoryService,
} from "@werft-ai/platform";
import type { wireMaskingRules } from "./masking-rules.ts";

type Pushed = NonNullable<
  Parameters<typeof createGitHubWebhookDeliveries>[0]["pushed"]
>;

/** What a push GitHub tells of wakes: the masking rules' check, the skills'. */
export const githubPushed =
  (
    maskingRules: Pick<ReturnType<typeof wireMaskingRules>, "pushed">,
    skillRepositories:
      | Pick<ReturnType<typeof createSkillRepositoryService>, "pushed">
      | undefined,
    logger: Pick<StructuredLogger, "info">,
  ): Pushed =>
  async ({ deliveryId, ...push }) => {
    maskingRules.pushed(push);
    if (skillRepositories === undefined) return;
    const woken = await skillRepositories.pushed(push);
    logger.info("A GitHub push woke skill repository checks", {
      delivery_id: deliveryId,
      installation_id: push.installationId,
      repository_id: push.repositoryId,
      ref: push.ref,
      woken,
    });
  };
