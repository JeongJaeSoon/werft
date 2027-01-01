import {
  githubWebhookSettingsSchema,
  retryGitHubWebhookUpdatesRequestSchema,
  retryGitHubWebhookUpdatesResponseSchema,
  updateGitHubWebhookSettingsRequestSchema,
  updateGitHubWebhookSettingsResponseSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import { EXAMPLE_RECEIPT_ID, SETTINGS_MANAGERS } from "../shared.ts";

export const githubWebhookSettingsApi = defineApi({
  getGitHubWebhookSettings: {
    method: "get",
    path: "/v1/github-webhook-settings",
    tag: "Installation settings",
    summary: "Where GitHub's App webhooks enter, for the whole installation",
    description: `${SETTINGS_MANAGERS} \`webhook_public_url\` is the https base an owner saved, where GitHub reaches this API; null when none is, and then Apps made from the console's manifest get no webhook and Git skills sync without push deliveries. \`webhook_url\` is what an App's webhook is set to (\`<base>/v1/github/webhook\`). \`apps\` are the Apps a save sets: one per App that a connection in any workspace holds a webhook secret for; \`other_workspaces\` counts the workspaces besides the caller's that hold it. An App added with its key and no webhook secret is not set. The value applies to every workspace of the installation.`,
    auth: "session",
    success: {
      status: 200,
      schema: named("GitHubWebhookSettings", githubWebhookSettingsSchema),
      description:
        "The saved address, the webhook URL, and the Apps a save sets.",
      example: {
        webhook_public_url: "https://hooks.example.com",
        webhook_url: "https://hooks.example.com/v1/github/webhook",
        apps: [
          {
            app_id: 123456,
            name: "werft-agent-1a2b",
            other_workspaces: 0,
            deliveries: {
              state: "ok",
              last: {
                received_at: "2026-01-01T00:00:00.000Z",
                event: "push",
                repository: "acme/skills",
                failure: null,
              },
              failed_24h: 0,
              mismatched: null,
            },
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  updateGitHubWebhookSettings: {
    method: "put",
    path: "/v1/github-webhook-settings",
    tag: "Installation settings",
    summary: "Save or clear where GitHub's App webhooks enter",
    description: `${SETTINGS_MANAGERS} \`webhook_public_url\`: an absolute https URL without a query, fragment or credentials, at most 2048 characters; a path prefix is kept and a trailing slash dropped. Null or an empty string clears it. A change is one transaction and one receipt (\`update_github_webhook_settings\`, the saved and the previous address); the value already saved answers 200 without \`receipt_id\`, leaves no receipt and sets no App. After a changed address commits, each App in \`apps\` is set to the new \`webhook_url\` on GitHub with its own JWT (\`PATCH /app/hook/config\`, the URL only: the secret and content type stay), and \`updates\` says what GitHub answered per App: \`updated\`, or \`failed\` with \`reason_code\` \`github_rejected\` (GitHub refused the App's token), \`url_refused\` (GitHub refused the URL), \`github_unreachable\`, or \`key_unreadable\` (no key of the App opens under this server's master key). A failed App keeps its old URL; the address stays saved either way, and POST /v1/github-webhook-settings/retry sends it again. What GitHub answered is in no receipt and is not kept. Clearing sets no App: GitHub's hook config cannot turn a webhook off.`,
    auth: "session",
    body: updateGitHubWebhookSettingsRequestSchema,
    requestExample: { webhook_public_url: "https://hooks.example.com" },
    success: {
      status: 200,
      schema: updateGitHubWebhookSettingsResponseSchema,
      description:
        "The settings after the change, and what GitHub said per App.",
      example: {
        webhook_public_url: "https://hooks.example.com",
        webhook_url: "https://hooks.example.com/v1/github/webhook",
        apps: [
          { app_id: 123456, name: "werft-agent-1a2b", other_workspaces: 0 },
        ],
        receipt_id: EXAMPLE_RECEIPT_ID,
        updates: [
          { app_id: 123456, name: "werft-agent-1a2b", outcome: "updated" },
        ],
      },
    },
    errors: [400, 401, 403, 503],
    errorNotes: {
      BAD_REQUEST:
        "Also when the address is not an https URL without a query, fragment or credentials (`details.reason_code: webhook_url_invalid`), or is longer than 2048 characters.",
    },
    idempotent: false,
  },
  retryGitHubWebhookUpdates: {
    method: "post",
    path: "/v1/github-webhook-settings/retry",
    tag: "Installation settings",
    summary: "Set Apps whose webhook update failed to the saved address again",
    description: `${SETTINGS_MANAGERS} \`app_ids\` (1 to 100) are App ids from a save's \`updates\`; each is set to the saved \`webhook_url\` on GitHub again, as the save does, and \`updates\` answers per App. An id that is no longer an App in \`apps\` answers \`failed\` with \`reason_code: not_found\` and \`name: null\`. Writes no receipt: the saved address does not change.`,
    auth: "session",
    body: retryGitHubWebhookUpdatesRequestSchema,
    requestExample: { app_ids: [123456] },
    success: {
      status: 200,
      schema: retryGitHubWebhookUpdatesResponseSchema,
      description: "What GitHub said per App.",
      example: {
        updates: [
          { app_id: 123456, name: "werft-agent-1a2b", outcome: "updated" },
        ],
      },
    },
    errors: [400, 401, 403, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "No address is saved (`details.reason_code: webhook_url_unset`): save one first.",
    },
    idempotent: false,
  },
});
