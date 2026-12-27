import type { SlackAppCleanup, SlackAppCleanupStep } from "@werft-ai/contracts";
import {
  KeyServiceError,
  SessionServiceError,
  type SurfaceAppCleanupOutcome,
  type SurfaceAppCleanupStore,
  type SurfaceAppCleanupTry,
  type SurfaceAppLifecycle,
  type SurfaceAppLookup,
  type SurfaceAppRecord,
} from "@werft-ai/platform";
import {
  SLACK_APP_GONE_CODES,
  SlackApiError,
  type SlackConfigApi,
  SlackRateLimitedError,
} from "./slack-config-api.ts";
import { makersAppRead, type SlackConfigTokens } from "./slack-config-token.ts";
import { isTokenGone } from "./slack-token-gone.ts";

/** The wait after the first failed try, the second and so on. */
const RETRY_AFTER_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];

// Slack answers these when it is unwell, not when it refuses.
const SLACK_UNWELL_CODES = new Set([
  "fatal_error",
  "internal_error",
  "request_timeout",
  "service_unavailable",
]);

const RETRYING_MESSAGE =
  "Werft closed the app, but Slack's side is not cleaned up yet: Werft tries again on its own";
const ADMIN_MESSAGE =
  "Werft closed the app, but Slack's side could not be cleaned up: delete the app in Slack's app management page (api.slack.com/apps), then check it again";
const TOKEN_LEFT_MESSAGE =
  "Werft closed the app, but Slack did not confirm that its bot token is revoked, so the token may still work: delete the app in Slack's app management page (api.slack.com/apps), which ends the token too, then check it again";
const BOT_TOKEN_UNREADABLE_MESSAGE =
  "Werft closed the app, but its bot token could not be opened on this server (the key differs, or the stored value is damaged), so it was not revoked in Slack: revoke it yourself in the app's settings (api.slack.com/apps, OAuth & Permissions), and delete the app there if it is still listed";

/** Asking again changes nothing until a person does something. */
const isRefusal = (error: unknown) =>
  error instanceof SlackApiError
    ? error.answered &&
      !(error instanceof SlackRateLimitedError) &&
      !SLACK_UNWELL_CODES.has(error.code)
    : error instanceof SessionServiceError &&
      error.code === "CONFIG_TOKEN_INVALID";

export type SlackAppCleanups = ReturnType<typeof createSlackAppCleanups>;

const FINISH_ATTEMPTS = 3;

/**
 * Records an app Slack has just made. When it cannot be (its row was
 * replaced meanwhile, its agent deleted, the database away) the app is taken
 * out of Slack again, so the next creation leaves no second one behind; null
 * then, or the KeyServiceError that kept its secrets from being sealed.
 */
export async function recordCreatedSlackApp(
  apps: Pick<SurfaceAppLifecycle, "finishCreate" | "bookUnkeptApp"> &
    Pick<SurfaceAppLookup, "find">,
  cleanups: SlackAppCleanups,
  input: Parameters<SurfaceAppLifecycle["finishCreate"]>[0],
): Promise<SurfaceAppRecord | null> {
  let failure: unknown;
  for (let attempt = 1; attempt <= FINISH_ATTEMPTS; attempt += 1) {
    try {
      return await apps.finishCreate(input);
    } catch (error) {
      failure = error;
    }
  }
  const { workspaceId, slackAppId } = input;
  const made = { appId: input.created.appId, maker: input.tokenUserId };
  // With nothing stored the row stays `creating`, and this one try is all.
  const unstored = {
    ...made,
    workspaceId,
    slackAppId,
    botToken: null,
    botTokenUnreadable: false,
    deleteRefused: false,
    attempt: 0,
  };
  const tried = await apps
    .bookUnkeptApp(workspaceId, slackAppId, made)
    .catch(() => unstored);
  if (tried === null) return apps.find(workspaceId, slackAppId);
  await cleanups.run(tried);
  if (failure instanceof KeyServiceError) throw failure;
  return null;
}

/**
 * Takes the apps Werft closed out of Slack: `auth.revoke` with the bot
 * token, then `apps.manifest.delete`. A token or app Slack no longer has
 * counts as done. Each call names the app of its own record, so an app made
 * since for the same agent is never touched.
 */
export function createSlackAppCleanups(deps: {
  store: SurfaceAppCleanupStore;
  tokens: SlackConfigTokens;
  api: Pick<SlackConfigApi, "revokeBotToken" | "deleteApp" | "exportApp">;
  logger?:
    | { warn(message: string, fields?: Record<string, unknown>): void }
    | undefined;
}) {
  const { store, tokens, api } = deps;

  async function revokeToken(botToken: string | null): Promise<unknown> {
    if (botToken === null) return null;
    try {
      await api.revokeBotToken(botToken);
      return null;
    } catch (error) {
      return isTokenGone(error) ? null : error;
    }
  }

  async function deleteApp(
    { workspaceId, appId, maker }: SurfaceAppCleanupTry,
    asked: boolean,
  ): Promise<unknown> {
    try {
      await tokens.withToken(workspaceId, (token) =>
        api.deleteApp(token, appId),
      );
      return null;
    } catch (error) {
      if (!(error instanceof SlackApiError) || !error.answered) return error;
      if (SLACK_APP_GONE_CODES.has(error.code)) return null;
      // Slack answers delete for an app removed in its own UI with
      // no_permission, which a foreign app gets too: export decides.
      const gone =
        error.code === "no_permission" &&
        (asked || maker !== null) &&
        (await makersAppRead(api, tokens, workspaceId, {
          appId,
          maker: asked ? null : maker,
        })
          .then((read) => read.gone)
          .catch(() => false));
      return gone ? null : error;
    }
  }

  /**
   * Makes the try and keeps its outcome. `asked`: an admin says the app is
   * out of Slack, so any user's token that finds it gone is believed.
   */
  async function run(
    tried: SurfaceAppCleanupTry,
    options: { asked?: boolean } = {},
  ): Promise<SlackAppCleanup> {
    const failures: [SlackAppCleanupStep, unknown][] = [];
    const notRevoked = await revokeToken(tried.botToken);
    if (notRevoked !== null) failures.push(["auth.revoke", notRevoked]);
    const notDeleted = tried.deleteRefused
      ? null
      : await deleteApp(tried, options.asked ?? false);
    if (notDeleted !== null)
      failures.push(["apps.manifest.delete", notDeleted]);
    for (const [method, error] of failures) {
      deps.logger?.warn("Slack app delete: Slack-side cleanup failed", {
        method,
        app_id: tried.appId,
        attempt: tried.attempt,
        ...(error instanceof SlackApiError
          ? { slack_error: error.code, answered: error.answered }
          : { error: error instanceof Error ? error.name : "unknown" }),
      });
    }
    const waitMs = RETRY_AFTER_MS[tried.attempt - 1];
    const deleteRefused = tried.deleteRefused || isRefusal(notDeleted);
    // A deleted app's token dies with it, so a refused revoke alone does not
    // end the tries; a refused delete leaves the token to be revoked first.
    const refused =
      deleteRefused && (notRevoked === null || isRefusal(notRevoked));
    const next: SurfaceAppCleanupOutcome["next"] =
      tried.botTokenUnreadable || refused
        ? "admin"
        : failures.length === 0
          ? "done"
          : waitMs === undefined
            ? "admin"
            : { inMs: waitMs };
    const steps = failures.map(([step]) => step);
    if (tried.deleteRefused) steps.push("apps.manifest.delete");
    const retrying = next !== "done" && next !== "admin";
    const cleanup: SlackAppCleanup = tried.botTokenUnreadable
      ? {
          outcome: "failed",
          failed_steps: ["auth.revoke", ...steps],
          message: BOT_TOKEN_UNREADABLE_MESSAGE,
          bot_token_unreadable: true,
          retrying,
        }
      : {
          outcome: steps.length === 0 ? "done" : "failed",
          failed_steps: steps,
          message:
            next === "done"
              ? null
              : retrying
                ? RETRYING_MESSAGE
                : notRevoked === null
                  ? ADMIN_MESSAGE
                  : TOKEN_LEFT_MESSAGE,
          bot_token_unreadable: false,
          retrying,
        };
    try {
      await store.settleCleanup(tried, {
        cleanup,
        tokenGone: notRevoked === null,
        deleteRefused,
        next,
      });
    } catch (error) {
      // The try's lease runs out and another one follows.
      deps.logger?.warn("Slack app delete cleanup not recorded", {
        slack_app_id: tried.slackAppId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return cleanup;
  }

  return {
    run,

    /** Makes the tries that are due, one after another; how many. */
    async drain(options: { limit: number; deadline: number }): Promise<number> {
      let count = 0;
      while (count < options.limit && Date.now() < options.deadline) {
        const tried = await store.claimCleanup();
        if (tried === null) break;
        await run(tried);
        count += 1;
      }
      return count;
    },
  };
}
