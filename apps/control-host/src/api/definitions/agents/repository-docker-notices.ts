import { listRepositoryDockerNoticesResponseSchema } from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const repositoryDockerNoticesApi = defineApi({
  listRepositoryDockerNotices: {
    method: "get",
    path: "/v1/repository-docker-notices",
    tag: "Agents",
    summary: "Repositories whose files turned docker on",
    description:
      "For the agents the caller administers (workspace agent managers, while an agent has no manager of its own): each repository whose `.werft/config.yaml` turned docker on, until the file turns it off or the agent blocks docker, oldest first. Signed in; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: listRepositoryDockerNoticesResponseSchema,
      description: "The repositories, per agent.",
      example: {
        items: [
          {
            agent_id: "019a0000-0000-7000-8000-0000000000a2",
            agent_name: "Builder",
            repository_id: "acme/billing",
            notified_at: "2026-12-01T00:00:00.000Z",
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
});
