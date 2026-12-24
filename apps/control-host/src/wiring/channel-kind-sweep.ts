// One channel brought in line with what Slack says it is now, for the slack
// role's scheduled check.
import {
  type ChannelKindChanged,
  type ChannelKindNow,
  type ChannelScopeChange,
  type ChannelSessionPlace,
  SecretDecryptError,
  type SecretStore,
  type SurfaceAppLookup,
  type SurfaceChannelLifecycle,
} from "@werft-ai/platform";
import {
  type createSlackBotApi,
  createSlackChannelKinds,
} from "./chat-slack.ts";

/**
 * Why a channel went unread when the stored bot token does not open: this
 * process's master key is not the one the API sealed it with.
 */
const KEY_MISMATCH = "master_key_mismatch";

/** Why a channel went unread when its agent has no Slack install. */
const NOT_INSTALLED = "SLACK_NOT_INSTALLED";

export type ChannelKindAnswer =
  | { kind: ChannelKindNow }
  | { unconfirmed: string };

/** Asks Slack with the agent's own bot token. */
export function slackChannelKindOf(deps: {
  apps: Pick<SurfaceAppLookup, "findForAgent">;
  secrets: Pick<SecretStore, "get">;
  api: ReturnType<typeof createSlackBotApi>;
}): (place: ChannelSessionPlace) => Promise<ChannelKindAnswer> {
  const kinds = createSlackChannelKinds({
    apps: deps.apps,
    secrets: deps.secrets,
    slack: deps.api,
  });
  return async (place) => {
    try {
      const kind = await kinds.kindOf(
        place.workspaceId,
        place.agentId,
        place.channelId,
      );
      return kind === "dm" ? { unconfirmed: "dm" } : { kind };
    } catch (error) {
      if (error instanceof SecretDecryptError) {
        return { unconfirmed: KEY_MISMATCH };
      }
      const code = (error as { code?: unknown }).code;
      return { unconfirmed: typeof code === "string" ? code : "failed" };
    }
  };
}

/**
 * Moves the channel's binding and sessions to the kind Slack reports. A channel
 * Slack cannot be asked about is left as it is, and one of an agent with no
 * install can only be narrowed, by its binding's kind. `asked` is whether
 * Slack told the kind.
 */
export async function followChannelKind(
  bindings: Pick<SurfaceChannelLifecycle, "channelKindChanged">,
  place: ChannelSessionPlace,
  options: {
    kindOf(place: ChannelSessionPlace): Promise<ChannelKindAnswer>;
  } & Pick<ChannelScopeChange, "ref" | "reason" | "by">,
): Promise<{ changed: ChannelKindChanged | null; asked: boolean }> {
  let unconfirmed: string | null = null;
  // Asked inside the move, after its lock on the channel: a binding
  // changed meanwhile is read as it is now.
  const changed = await bindings.channelKindChanged(
    place,
    async (inside) => {
      const now = await options.kindOf(place);
      if ("kind" in now) return now.kind;
      unconfirmed = now.unconfirmed;
      if (unconfirmed !== NOT_INSTALLED) return null;
      // Without Slack only narrowing is safe: a public binding may be stale,
      // and a session widened on it would already have been seen.
      return (await inside.bindingKind()) === "public_channel"
        ? null
        : "private_channel";
    },
    {
      ref: options.ref,
      reason: options.reason,
      by: options.by,
      noInstall: () => unconfirmed === NOT_INSTALLED,
    },
  );
  return { changed, asked: unconfirmed === null };
}
