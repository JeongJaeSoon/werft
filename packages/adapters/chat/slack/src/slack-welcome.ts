import {
  SLACK_BINDING_LIST_LIMIT,
  SLACK_FEATURES,
  type SlackFinalizeWarning,
  slackAppCan,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  AgentStore,
  ChannelJoinable,
  SurfaceAppLookup,
  SurfaceBindingAdmin,
  SurfaceOutboxEntry,
  SurfaceOutboxWriter,
  WelcomeOutcome,
} from "@werft-ai/platform";
import type { ChannelGuests } from "./slack-channel-guests.ts";
import type { SlackChannelRef } from "./slack-channel-members.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import type { SlackInstallFinalize } from "./slack-install-service.ts";

const GREETING: Record<
  UserLocale,
  (agentName: string, emoji: boolean) => string
> = {
  ko: (name, emoji) =>
    `안녕하세요, ${name}입니다. 이 채널에 연결되었습니다. ${emoji ? "멘션하거나 글에 🤖를 붙이면" : "멘션하면"} 답하겠습니다.`,
  en: (name, emoji) =>
    `Hi, I'm ${name}. I'm connected to this channel. Mention me${emoji ? " or put 🤖 on a message" : ""} and I'll answer.`,
  ja: (name, emoji) =>
    `こんにちは、${name}です。このチャンネルに接続されました。メンションする${emoji ? "か、投稿に🤖を付ける" : ""}と回答します。`,
};

/**
 * The welcome's words; the outbox escapes them, so a name mentions no one.
 * `emoji`: the agent's app hears an emoji put on a message. `listens`: the
 * channel's listen setting lets a mention through.
 */
export function slackWelcomeText(
  agentName: string,
  emoji: boolean,
  listens: boolean,
): string {
  return listens
    ? GREETING.ko(agentName, emoji)
    : `안녕하세요, ${agentName}입니다. 이 채널에 연결되었습니다. 이 채널에서는 듣기가 꺼져 있어 멘션에 답하지 않습니다.`;
}

/**
 * What a channel is told when the team that manages its agent has no budget:
 * who the agent is and how to call it, in the agent's language, with no model
 * asked. The outbox escapes it, so a name mentions no one.
 */
export function slackGreetingText(
  agentName: string,
  locale: UserLocale,
  emoji: boolean,
): string {
  return GREETING[locale](agentName, emoji);
}

/**
 * One welcome per home binding: a new release, a rollback or a home moved
 * back all find it taken. The store also refuses a channel that heard one under
 * another binding or under the earlier per-release key.
 */
export function deploymentWelcomeKey(
  agentId: string,
  homeBindingId: string,
): string {
  return `deployment-welcome:${agentId.toLowerCase()}:${homeBindingId.toLowerCase()}`;
}

/** Every path that welcomes builds its row here. */
export function deploymentWelcome(input: {
  workspaceId: string;
  agentId: string;
  agentName: string;
  /** The app hears an emoji put on a message. */
  emoji: boolean;
  /** The home's listen setting lets a mention through. */
  listens: boolean;
  slackAppId: string;
  installationId: string;
  homeBindingId: string;
  channelId: string;
}): SurfaceOutboxEntry {
  return {
    workspaceId: input.workspaceId,
    agentId: input.agentId.toLowerCase(),
    appId: input.slackAppId,
    installationId: input.installationId,
    kind: "welcome",
    channelId: input.channelId,
    threadTs: "",
    surfaceUserId: null,
    sessionId: null,
    sessionLinkId: null,
    body: {
      text: slackWelcomeText(input.agentName, input.emoji, input.listens),
    },
    dedupeKey: deploymentWelcomeKey(input.agentId, input.homeBindingId),
  };
}

export type SlackWelcomeOutcome = WelcomeOutcome;

// What asking Slack again can change.
const WAITING_ON_SLACK = new Set<SlackWelcomeOutcome["status"]>([
  "unknown_membership",
  "awaiting_invite",
  "config_error",
  "join_failed",
]);

/**
 * The welcome: each home channel of the agent hears once. Joining a public home
 * comes first; a private one waits for the invite. A channel with a guest or
 * someone of another organization hears nothing, and neither does one that
 * cannot be told yet; the sweep asks again.
 */
export function createSlackWelcome(deps: {
  agents: Pick<AgentStore, "get" | "releaseSuperseded">;
  bindings: Pick<SurfaceBindingAdmin, "list">;
  apps: Pick<SurfaceAppLookup, "findForAgent">;
  outbox: Pick<SurfaceOutboxWriter, "enqueue">;
  /** Null without a bot token source: membership is only what was stored. */
  join: ChannelJoinable | null;
  /**
   * Null where the channel's members are not read (the API and the event
   * handlers): a welcome that is due there waits for the worker's sweep.
   */
  guests: ((channel: SlackChannelRef) => Promise<ChannelGuests>) | null;
  logger: SlackInboxLogger;
}) {
  async function homeOf(workspaceId: string, agentId: string) {
    const [home] = await deps.bindings.list(workspaceId, agentId, 1);
    if (
      home === undefined ||
      !home.home ||
      home.status !== "ready" ||
      home.mode === "off" ||
      home.channelId === null ||
      home.installationId === null
    ) {
      return null;
    }
    return {
      ...home,
      channelId: home.channelId,
      installationId: home.installationId,
    };
  }

  /** The home and the release it would hear now; a status when none. */
  async function target(
    workspaceId: string,
    agentId: string,
  ): Promise<
    | { status: "no_home" | "no_release" | "rollback" }
    | {
        home: NonNullable<Awaited<ReturnType<typeof homeOf>>>;
        releaseId: string;
        agentName: string;
      }
  > {
    const home = await homeOf(workspaceId, agentId);
    if (home === null) return { status: "no_home" };
    const detail = await deps.agents.get(workspaceId, agentId);
    const releaseId = detail?.agent.active_settings_id;
    if (!detail || !releaseId) return { status: "no_release" };
    if (await deps.agents.releaseSuperseded(workspaceId, agentId, releaseId)) {
      return { status: "rollback" };
    }
    return { home, releaseId, agentName: detail.agent.name };
  }

  /**
   * `ask`: ask Slack (and join) before deciding; otherwise only the stored
   * membership counts, so nothing but the database is read.
   */
  async function welcome(
    workspaceId: string,
    agentId: string,
    options: { ask: boolean },
  ): Promise<SlackWelcomeOutcome> {
    let found = await target(workspaceId, agentId);
    if ("status" in found) return found;
    const { home } = found;
    const channelId = home.channelId;
    let membership = home.membership;
    if (options.ask && deps.join !== null) {
      await deps.join(home);
      // The home may have moved, the release rolled back or an invite
      // landed while Slack answered: what is stored now decides.
      found = await target(workspaceId, agentId);
      if ("status" in found) return found;
      if (found.home.id !== home.id || found.home.channelId !== channelId) {
        return { status: "no_home" };
      }
      membership = found.home.membership;
    }
    if (membership === null) return { status: "unknown_membership", channelId };
    if (membership.state !== "joined") {
      return { status: membership.state, channelId, error: membership.error };
    }
    const app = await deps.apps.findForAgent(workspaceId, agentId);
    if (app === null) return { status: "not_installed" };
    if (deps.guests === null) return { status: "deferred", channelId };
    const guests = await deps.guests({
      workspaceId,
      agentId,
      installationId: home.installationId,
      channelId,
    });
    if (guests === "present") return { status: "guests_present", channelId };
    if (guests === "unknown") return { status: "guests_unknown", channelId };
    const status = await deps.outbox.enqueue(
      deploymentWelcome({
        workspaceId,
        agentId,
        agentName: found.agentName,
        emoji: slackAppCan(app, SLACK_FEATURES.quick_asks),
        listens: found.home.listen !== "off",
        slackAppId: app.id,
        installationId: home.installationId,
        homeBindingId: home.id,
        channelId,
      }),
      // Moved, turned off or rolled back since it was read: not this home.
      { bindingId: home.id, releaseId: found.releaseId },
    );
    if (status === "not_home") return { status: "no_home" };
    if (status === "link_closed") {
      throw new Error("A welcome row names no session link");
    }
    return { status, channelId };
  }

  const logOutcome = (
    agentId: string,
    releaseId: string,
    outcome: SlackWelcomeOutcome,
  ) => {
    if (outcome.status === "enqueued" || outcome.status === "duplicate") return;
    deps.logger.info("Deployment welcome not enqueued", {
      agent_id: agentId,
      release_id: releaseId,
      ...outcome,
    });
  };

  return {
    welcome,

    /**
     * The install's welcome step: every bound channel is joined (or found
     * waiting), then the home hears the active release. What the bot is not in
     * yet comes back as warnings naming the channel.
     */
    finalize: (async (installed) => {
      const warnings: SlackFinalizeWarning[] = [];
      const bindings = await deps.bindings.list(
        installed.workspaceId,
        installed.agentId,
        SLACK_BINDING_LIST_LIMIT,
      );
      for (const binding of bindings) {
        if (binding.channelId === null || deps.join === null) continue;
        const membership = await deps.join(binding);
        if (membership !== null && membership.state !== "joined") {
          warnings.push({
            code: membership.state,
            channel_id: binding.channelId,
            ...(membership.error === null ? {} : { error: membership.error }),
          });
        }
      }
      await welcome(installed.workspaceId, installed.agentId, { ask: false });
      return { finalized: true, warnings };
    }) satisfies SlackInstallFinalize,

    /**
     * A release went live. A rollback, to a release older than one already
     * activated, says nothing on any path, even when that release was never
     * announced. The row is enqueued before this returns when the bot is
     * known to be in the home; otherwise Slack is asked after, so the
     * activation never waits on it. Never throws: a welcome that cannot go
     * is logged and left on the binding.
     */
    async activated(
      workspaceId: string,
      agentId: string,
      releaseId: string,
    ): Promise<SlackWelcomeOutcome | null> {
      try {
        // The release live by then is what is announced; `releaseId` names
        // the activation in the log.
        const outcome = await welcome(workspaceId, agentId, { ask: false });
        if (!WAITING_ON_SLACK.has(outcome.status) || deps.join === null) {
          logOutcome(agentId, releaseId, outcome);
          return outcome;
        }
        void welcome(workspaceId, agentId, { ask: true }).then(
          (asked) => logOutcome(agentId, releaseId, asked),
          (error: unknown) =>
            deps.logger.warn("Deployment welcome failed", {
              agent_id: agentId,
              release_id: releaseId,
              error,
            }),
        );
        return outcome;
      } catch (error) {
        deps.logger.warn("Deployment welcome failed", {
          agent_id: agentId,
          release_id: releaseId,
          error,
        });
        return null;
      }
    },
  };
}
