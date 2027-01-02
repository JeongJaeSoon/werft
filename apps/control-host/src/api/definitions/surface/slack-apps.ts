import {
  agentIdParamsSchema,
  createSlackAppRequestSchema,
  createSlackAppResponseSchema,
  deleteSlackAppResponseSchema,
  getSlackAppBotsResponseSchema,
  getSlackAppManifestResponseSchema,
  getSlackAppResponseSchema,
  listWorkspaceSlackAppsResponseSchema,
  putSlackAppBotsRequestSchema,
  recheckSlackAppEventsResponseSchema,
  slackAppParamsSchema,
  slackAppSettingsSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_SLACK_APP } from "../shared.ts";

const APPS_APP_ID_PARAMETER = "The Slack app's id.";

export const slackAppsApi = defineApi({
  listWorkspaceSlackApps: {
    method: "get",
    path: "/v1/workspaces/{id}/slack/apps",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "List the Slack apps this console made in the workspace",
    description:
      "Every agent app and the account-link app the platform made here and still keeps (`creating` or `created`): the link app first, then agent apps by agent name. Manual apps and ones failed, abandoned or deleted are left out. Each agent app names its agent, whether the agent's bot is installed now and whether the agent is `deleted`: the app of a deleted agent stays until an owner deletes it. `token_team_changed` marks an app made in another Slack workspace than the workspace's App Configuration Token is of now, which goes on working but cannot be changed or installed with it. `left_in_slack` has the apps closed here that Werft could not take out of Slack and no longer tries to, and any still `deleting` since an earlier release: an owner deletes each there, then calls `POST /v1/workspaces/{id}/slack/apps/{app_id}/cleanup`. One whose `secrets.slack_bot_token` is still stored has a bot token Slack did not confirm revoked, which may still work until the app is deleted. Owners only; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: listWorkspaceSlackAppsResponseSchema,
      description: "The made apps; secrets only as whether each is stored.",
      example: {
        items: [
          {
            slack_app: EXAMPLE_SLACK_APP,
            agent: {
              id: EXAMPLE_SLACK_APP.agent_id,
              name: "Release notes",
              slug: "release-notes",
              installed: true,
            },
          },
        ],
        left_in_slack: [],
      },
    },
    errors: [401, 403, 404, 503],
  },
  deleteSlackApp: {
    method: "delete",
    path: "/v1/workspaces/{id}/slack/apps/{app_id}",
    params: slackAppParamsSchema,
    parameters: { app_id: APPS_APP_ID_PARAMETER },
    tag: "Workspace settings",
    summary: "Delete one of the workspace's Slack apps",
    description:
      "Closes the app in Werft first, in one transaction: the row becomes `deleted`, its stored secrets but the bot token are dropped, and its installs, the agent identities pinned to them, their channel bindings, its outbox messages not yet being sent (closed as `app_deleted`) and its agent's judgment buffer for those channels are closed, all or nothing, with a `delete_slack_app` receipt (what it closed, never a token); when that fails nothing is closed. Running sessions and their turns stay; what a running session sends to the app afterwards is refused as `app_deleted`. Then Slack is asked to revoke the bot token (`auth.revoke`), which is dropped once Slack no longer takes it, and to delete the app (`apps.manifest.delete` with the config token); a token or app Slack no longer has counts as done. When either fails, the delete still succeeds and `slack_cleanup` names the failed steps. While `slack_cleanup.retrying` is true Werft tries them again on its own, four more times over about three hours, a restart of the server included; false means an owner deletes the app in Slack's app management page and then calls `POST /v1/workspaces/{id}/slack/apps/{app_id}/cleanup`, which is where it stops at once when Slack refuses the delete or no config token works. Only when the revoke then got no answer is it tried again as often, alone, before the owner is waited for. While `auth.revoke` is among the failed steps the token may still work; deleting the app in Slack ends it too. Each try's outcome replaces the receipt's `slack_cleanup`. A bot token that does not open on this server (sealed under another master key, or its stored value is damaged) does not stop the delete: it is dropped unopened like the other secrets, `auth.revoke` is never sent and is named failed, and `slack_cleanup.bot_token_unreadable` and the receipt's `bot_token_unreadable` are true: revoke the token in the app's settings in Slack. An uninstall or token revoke event Slack sends later changes nothing. Only an app recorded in this workspace's Slack apps can be named. An agent's app takes a workspace owner or that agent's manager; any other app a workspace owner. An app Slack no longer has counts as deleted. One still being created answers 409 SLACK_APP_CREATING. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: deleteSlackAppResponseSchema,
      description:
        "Closed in Werft; the app as now stored. `slack_cleanup` is what Slack's side came to, null when the app was already deleted.",
      example: {
        slack_app: {
          ...EXAMPLE_SLACK_APP,
          state: "deleted",
          secrets: {
            slack_signing_secret: {
              configured: false,
              last4: null,
              updated_at: null,
              updated_by: null,
            },
            slack_client_secret: {
              configured: false,
              last4: null,
              updated_at: null,
              updated_by: null,
            },
            slack_bot_token: {
              configured: false,
              last4: null,
              updated_at: null,
              updated_by: null,
            },
          },
        },
        slack_cleanup: {
          outcome: "done",
          failed_steps: [],
          message: null,
          bot_token_unreadable: false,
          retrying: false,
        },
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["SLACK_APP_CREATING"] },
    idempotent: false,
  },
  recheckDeletedSlackApp: {
    method: "post",
    path: "/v1/workspaces/{id}/slack/apps/{app_id}/cleanup",
    params: slackAppParamsSchema,
    parameters: { app_id: APPS_APP_ID_PARAMETER },
    tag: "Workspace settings",
    summary: "Check a deleted Slack app again after removing it in Slack",
    description:
      "For an app in `left_in_slack` of `GET /v1/workspaces/{id}/slack/apps`: an owner deletes it in Slack's app management page, then calls this. Slack is asked once more to revoke the bot token and to delete the app, and an app Slack says is not there counts as done, whichever Slack user's config token asked. What fails without an answer is tried again on its own; what Slack refuses waits for the owner again. Writes a `recheck_slack_app_delete` receipt with the outcome. When nothing waits for an owner, nothing is tried and `slack_cleanup` is null. Owners only; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: deleteSlackAppResponseSchema,
      description: "What the try came to.",
      example: {
        slack_app: { ...EXAMPLE_SLACK_APP, state: "deleted" },
        slack_cleanup: {
          outcome: "done",
          failed_steps: [],
          message: null,
          bot_token_unreadable: false,
          retrying: false,
        },
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  getSlackAppManifest: {
    method: "get",
    path: "/v1/agents/{id}/slack/app/manifest",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Read the agent app manifest as YAML",
    description:
      "Builds the manifest from the agent and server configuration without reading secret values. Owners, the agent's managers and the active people in its managing team and additional teams, with a web session only.",
    auth: "session",
    success: {
      status: 200,
      schema: getSlackAppManifestResponseSchema,
      description: "The generated manifest without secret values.",
      example: { manifest_yaml: "display_information:\n  name: Agent\n" },
    },
    errors: [401, 403, 404, 503],
  },
  getSlackAppSettings: {
    method: "get",
    path: "/v1/agents/{id}/slack/app/settings",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Read whether the agent answers only when mentioned in Slack",
    description:
      "Returns `mention_only`: `true` (the initial value) answers only a mention, `false` also any person's top-level message without one. Either way, a reply in a thread already linked to the agent's session continues it without a mention. It covers every channel in use, connected before or after; DMs do not follow it. Owners, the agent's managers and the active people in its managing team and additional teams, with a web session only.",
    auth: "session",
    success: {
      status: 200,
      schema: slackAppSettingsSchema,
      description: "The saved setting.",
      example: { mention_only: true },
    },
    errors: [401, 403, 404, 503],
  },
  putSlackAppSettings: {
    method: "put",
    path: "/v1/agents/{id}/slack/app/settings",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Save whether the agent answers only when mentioned in Slack",
    description:
      "Saves `mention_only` for every channel of the agent that is in use, the ones already connected included; the next message reads it. DMs do not follow it. Agent managers with a web session only.",
    auth: "session",
    body: slackAppSettingsSchema,
    requestExample: { mention_only: false },
    success: {
      status: 200,
      schema: slackAppSettingsSchema,
      description: "The saved setting.",
      example: { mention_only: true },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  getSlackAppBots: {
    method: "get",
    path: "/v1/agents/{id}/slack/app/bots",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "List the Slack bots the agent may answer",
    description:
      "Reads the bot accounts of the agent's installed Slack workspace from Slack (`users.list`) now, without the bots of this Werft install's agents (the agent's own among them) or bots of other teams. Agents of one install do not call each other over Slack. Each says whether the agent answers it (`allowed`). The live bots come first, by name; then the allowed bots Slack deleted, deactivated or no longer lists (`state: gone`, `name` null when Slack lists it no longer). The agent answers an allowed bot only when that bot mentions it directly outside a DM; an empty list answers no bot. `truncated` is true when the workspace has more members than one read covers (20 pages of `users.list`): an allowed bot outside what was read is not asked about again and comes as `state: unverified` (`name` null); it stays saved and the agent still answers it. A bot missing from `items` can be added by its Slack user id. 409 SLACK_NOT_INSTALLED while the agent's app is not installed; 503 while Slack limits or does not answer. Owners, the agent's managers and the active people in its managing team and additional teams, with a web session only.",
    auth: "session",
    success: {
      status: 200,
      schema: getSlackAppBotsResponseSchema,
      description: "The workspace's bots and the allowed ones that are gone.",
      example: {
        items: [
          {
            user_id: "U0REVIEW",
            name: "code-review",
            state: "active",
            allowed: true,
          },
        ],
        truncated: false,
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["SLACK_NOT_INSTALLED"] },
  },
  putSlackAppBots: {
    method: "put",
    path: "/v1/agents/{id}/slack/app/bots",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Save which Slack bots the agent answers",
    description:
      "Adds `add_user_ids` to the agent's allowed bots and takes `remove_user_ids` out (Slack user ids, none twice in a list; the request body limit is the only bound on how many). Both apply to the list as it is when saved, so what someone else saved meanwhile stays; an id already there, or already gone, changes nothing. `allowed_user_ids`, the whole list, is still taken and answers 409 REVISION_CONFLICT with `details.reason_code` `list_changed` when it is not the saved list. A bot added must be a live bot of the installed Slack workspace that belongs to no agent of this Werft install; otherwise 400 with `details.reason_code` `slack_bot_own` (the agent's own bot), `slack_bot_werft_agent` (another agent's bot of this install), `slack_bot_other_team` (a bot of another team, Slack Connect's included) or `slack_bot_unknown` (no live bot), and `details.user_ids` naming the ids refused for that reason. A bot already allowed may stay after Slack lost it. The next event reads the list. A turn an allowed bot starts acts as the agent with no person behind it, so it uses no one's personal connection, and counts toward the session's cost limit. Only the ids not allowed yet are checked with Slack (`users.info` one by one past the read pages); when Slack limits that check, 503 with `Retry-After` and nothing is saved. A save that adds no bot is written before Slack is read, so Slack not answering never holds it up: when Slack then does not answer, the saved bots come back as `unverified` with `truncated: true`. Answers the list as GET does. Agent managers with a web session only.",
    auth: "session",
    body: putSlackAppBotsRequestSchema,
    requestExample: { add_user_ids: ["U0REVIEW"] },
    success: {
      status: 200,
      schema: getSlackAppBotsResponseSchema,
      description: "The workspace's bots with the saved list.",
      example: {
        items: [
          {
            user_id: "U0REVIEW",
            name: "code-review",
            state: "active",
            allowed: true,
          },
        ],
        truncated: false,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["SLACK_NOT_INSTALLED", "REVISION_CONFLICT"] },
    idempotent: false,
  },
  getSlackApp: {
    method: "get",
    path: "/v1/agents/{id}/slack/app",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The agent's Slack app, if the platform made one",
    description:
      "The agent's live Slack app (`creating`, `created` or `deleting`), or null when it has none. Secrets appear only as whether each is stored; `secrets.slack_bot_token.configured` says whether Slack handed over a bot token; an install refused after the code exchange keeps it, so the agent's `slack_bot` identity is what says the app is installed. The install link comes from `POST /v1/agents/{id}/slack/install/start`. `warnings` says why every Slack mention and DM would be refused with a notice in the thread: `no_active_settings` before an activation, `settings_unavailable` (with the `settings_id`) while the active settings' connection is disabled or gone, or its model left the connection's list, and `repository_required` (with the `settings_id`) while a session cannot start: the settings name a repository the catalog or the workspace's repository ceiling does not allow, or the agent's GitHub settings cannot be read. Connecting is not blocked. `config_token_issuer_changed` (with the app's maker as `previous_user_id` and the token's issuer as `user_id`) says the App Configuration Token now belongs to another Slack user than the one who made this app, who may not be able to manage it or install it. `slack_app.token_team_changed` says more: the app was made in another Slack workspace (`made_in_team_id`) than the token is of now (`token_team_id`), so it can be neither changed nor installed until a token of that workspace is back; an installed app goes on working. It is left out for an app made before its Slack workspace was kept. `config_token` is the workspace's App Configuration Token state (`unset`, `active`, `needs_reentry`), readable here by the agent's managers too: only `active` can create the app, and only an owner can set it. `events.last_received_at` is when a request signed by the app last reached the events route (kept to within a minute), absent before any; `events.state` stays `verified` when Slack stops sending, so an old `last_received_at` on an app that should be busy says events are being lost before they arrive. `manifest_sync` is the last check of the app's manifest against this server's build, null before any: each start of the API reads every agent app's manifest from Slack (`apps.manifest.export`) and, when only its bot events differ, sends the whole manifest again, which Slack takes without a new install; an app whose bot scopes differ is left for an owner. A recheck and an install's Finalize record their send too. `manifest_sync.error` null: nothing is left for the server to send on its own (the manifest was current or was sent, or it waits for an install: no event subscription yet, or bot scopes that changed). Otherwise the app needs an update: `config_token_inactive` (no active App Configuration Token, nothing was read or sent), `events_url_unset`, `slack_refused` or `no_answer`; the next start or a recheck tries again. `reauthorization` lists the bot scopes this build asks for that the installed app's bot token was not granted (`missing_scopes`), null when it holds them all or before the grant is known (the install records it, each start of the API reads it again from Slack with `auth.test`): Slack needs the manifest and a new install (OAuth) before they apply, which `POST /v1/agents/{id}/slack/app/approval/start` does in one step. `missing_features` names the features those scopes belong to, which stay off until then. Owners, the agent's managers and the active people in its managing team and additional teams; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: getSlackAppResponseSchema,
      description: "The agent's app, or null.",
      example: {
        slack_app: EXAMPLE_SLACK_APP,
        event_url:
          "https://agents.example.test/v1/slack/events/019a0000-0000-7000-8000-0000000000c1",
        events: {
          state: "verified",
          checked_at: "2026-10-28T00:00:00.000Z",
          url: "https://agents.example.test/v1/slack/events/019a0000-0000-7000-8000-0000000000c1",
          last_received_at: "2026-11-24T01:12:00.000Z",
        },
        manifest_sync: { error: null, checked_at: "2026-11-25T00:00:00.000Z" },
        missing_features: [],
        reauthorization: null,
        warnings: [],
        config_token: "active",
      },
    },
    errors: [401, 403, 404, 503],
  },
  recheckSlackAppEvents: {
    method: "post",
    path: "/v1/agents/{id}/slack/app/events/recheck",
    params: agentIdParamsSchema,
    tag: "Agents",
    // Sending the same manifest again is harmless.
    idempotent: false,
    summary: "Send the agent app's Request URL to Slack again",
    description:
      "Sends the app's whole manifest again with its Request URL (`apps.manifest.update`), as the install does. Slack may not check an unchanged URL again; Retry (or Verify) on the app's Event Subscriptions page makes it check. Slack's check arrives as a signed `url_verification`, which the events route answers with its challenge and nothing else; the app then reads `events.state: verified`. An app already verified stays verified, also when the URL changes, since Slack carries a verified Request URL over a manifest update without checking it again; a refused update of a changed URL reads `failed`. `events.url` is the Request URL last sent to Slack, null before any. `reinstall_required: true` means Slack answered that the manifest asks for a scope the install lacks: the app must be installed again before the new scopes apply. The send is recorded in `manifest_sync`, so an app that needed an update reads `error: null` after it. Owners and the agent's managers from a signed-in console; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: recheckSlackAppEventsResponseSchema,
      description: "The agent's app after the manifest was sent.",
      example: {
        reinstall_required: false,
        slack_app: EXAMPLE_SLACK_APP,
        event_url:
          "https://agents.example.test/v1/slack/events/019a0000-0000-7000-8000-0000000000c1",
        events: {
          state: "verified",
          checked_at: "2026-10-28T00:00:00.000Z",
          url: "https://agents.example.test/v1/slack/events/019a0000-0000-7000-8000-0000000000c1",
        },
        manifest_sync: { error: null, checked_at: "2026-11-25T00:00:00.000Z" },
        missing_features: [],
        reauthorization: null,
        warnings: [],
        config_token: "active",
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["CONFIG_TOKEN_INVALID"] },
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also without an https events address (`CONSOLE_ORIGIN`, or the address saved with PUT /v1/slack-settings when events enter apart from the console), or when Slack refuses or loses the manifest update.",
    },
  },
  createSlackApp: {
    method: "post",
    path: "/v1/agents/{id}/slack/app",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Create the agent's Slack app",
    description:
      "Creates one Slack app for the agent with the workspace's App Configuration Token (`apps.manifest.create`): the agent's name, its bot, the agent view and the bot scopes, with no event subscriptions yet. The app is recorded as `creating` before Slack is asked; its signing and client secrets are stored by the server under the app and never returned. Asking again for an agent that has its app returns the same app with `created: false`. If Slack's answer was lost the app stays `creating` and the next request answers 409 SLACK_APP_CREATING; once `uncertain` (a read says so too), a workspace owner checks api.slack.com/apps, deletes any app made then, and retries with `replace_uncertain: true`. That retry takes `workspace.manage`, and its `recreate_slack_app` receipt says how it ended. An app Slack made that could not be recorded is deleted in Slack again. `warnings` says when the config token now belongs to another Slack user than the one who made the workspace's previous app (`config_token_issuer_changed`), and, as on GET, when the active settings cannot start a session (`settings_unavailable`, `repository_required`); none stops the request. The agent needs active settings. Installing it into Slack starts at `POST /v1/agents/{id}/slack/install/start`. Owners and the agent's managers from a signed-in console; API keys are refused.",
    auth: "session",
    body: createSlackAppRequestSchema,
    requestExample: { replace_uncertain: false },
    success: {
      status: 200,
      schema: createSlackAppResponseSchema,
      description:
        "The agent's app, whether this request created it, and any warnings.",
      example: {
        slack_app: EXAMPLE_SLACK_APP,
        created: true,
        warnings: [],
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: [
        "AGENT_NOT_ACTIVE",
        "CONFIG_TOKEN_INVALID",
        "SLACK_APP_CREATING",
        "REVISION_CONFLICT",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT: "Here: the agent's app is being deleted.",
      BACKEND_UNAVAILABLE:
        "Also when the API runs without `CONSOLE_ORIGIN`, when Slack refused the manifest (`error.details.slack_error`; nothing was created) or could not be reached.",
    },
    idempotent: false,
  },
});
