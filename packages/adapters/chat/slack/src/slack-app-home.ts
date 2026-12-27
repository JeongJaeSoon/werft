import {
  DEFAULT_USER_LOCALE,
  SLACK_BINDING_LIST_LIMIT,
  SLACK_FEATURES,
  slackAppCan,
} from "@werft-ai/contracts";
import type {
  AgentIdentityStore,
  SurfaceAppLookup,
  SurfaceBindingAdmin,
  SurfaceOutboxWriter,
} from "@werft-ai/platform";
import { z } from "zod";
import type { SlackBotApi } from "./slack-config-api.ts";
import {
  confirmSlackPerson,
  type SlackPersonDeps,
} from "./slack-confirmed-person.ts";
import { agentForSlackEvent } from "./slack-decision.ts";
import type { SlackHome } from "./slack-home.ts";
import { type HomeViewer, slackAppHomeView } from "./slack-home-view.ts";
import type { SlackInboundHandler } from "./slack-inbox.ts";

const appHomeOpenedSchema = z.object({
  type: z.literal("app_home_opened"),
  user: z.string().regex(/^[A-Z0-9]{2,32}$/),
  tab: z.string().optional(),
});

/**
 * The `slack` role's handler for `app_home_opened`: the Home tab is drawn
 * again for the one who opened it, in their Werft language when their Slack
 * account is linked. Who they are is asked of Slack and of the store before
 * each drawing. It writes nothing and opens no DM; opening the Messages tab
 * draws nothing. Every other event goes to `next`.
 */
export function createSlackAppHomeHandler(deps: {
  agents: Pick<AgentIdentityStore, "resolveSlackEvent">;
  apps: Pick<SurfaceAppLookup, "findForAgent" | "manifestAgent">;
  bindings: Pick<SurfaceBindingAdmin, "list">;
  links: SlackPersonDeps["links"];
  readers: Pick<SurfaceOutboxWriter, "readerLocale">;
  slack: Pick<SlackBotApi, "publishView" | "userInfo">;
  botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
  /** The console's Slack settings of the agent; null with no console. */
  settingsUrl(agentId: string): string | null;
  /** The web page where a person links their accounts; empty with no console. */
  connectUrl: string;
  logger: SlackPersonDeps["logger"];
  /** `work` and `accounts` are a confirmed person's own part of the tab. */
  home: Pick<SlackHome, "work" | "accounts" | "codeChannels">;
  now?: () => Date;
  next: SlackInboundHandler;
}): SlackInboundHandler {
  const now = deps.now ?? (() => new Date());
  return async (claim) => {
    const event = (claim.payload as { event?: { type?: unknown } }).event;
    if (event?.type !== "app_home_opened") return deps.next(claim);
    const parsed = appHomeOpenedSchema.safeParse(event);
    if (!parsed.success || parsed.data.tab !== "home") return;
    const slackUserId = parsed.data.user;
    const resolved = await agentForSlackEvent(deps.agents, {
      appId: claim.appId,
      teamId: claim.teamId,
      agentId: claim.agentId,
    });
    if (resolved.status === "dropped") return;
    const { workspaceId, agentId } = resolved;
    const agent = await deps.apps.manifestAgent(workspaceId, agentId);
    if (agent === null || deps.slack.publishView === undefined) return;
    const botToken = await deps.botToken(claim.workspaceId, claim.slackAppId);
    if (botToken === null) return;
    const bindings = await deps.bindings.list(
      workspaceId,
      agentId,
      SLACK_BINDING_LIST_LIMIT,
    );
    const connected = bindings.flatMap((binding) =>
      binding.installationId === resolved.installationId &&
      binding.status === "ready" &&
      binding.mode !== "off" &&
      binding.channelKind === "public_channel" &&
      binding.channelId !== null
        ? [binding.channelId]
        : [],
    );
    const codeChannels = await deps.home.codeChannels(workspaceId, connected);
    const channelIds = connected.filter((id) => !codeChannels.has(id));
    const app = await deps.apps.findForAgent(workspaceId, agentId);
    const locale =
      (await deps.readers.readerLocale({
        workspaceId,
        teamId: claim.teamId,
        surfaceUserId: slackUserId,
        agentId,
      })) ?? DEFAULT_USER_LOCALE;
    const person = await confirmSlackPerson(deps, {
      workspaceId,
      teamId: claim.teamId,
      slackUserId,
      botToken,
    });
    let viewer: HomeViewer;
    if (person.kind === "confirmed") {
      const at = {
        workspaceId,
        agentId,
        slackAppId: claim.slackAppId,
        appId: claim.appId,
        teamId: claim.teamId,
        slackUserId,
      };
      const [work, accounts] = await Promise.all([
        deps.home.work(person, at),
        deps.home.accounts(person, at),
      ]);
      viewer = { kind: "confirmed", work, accounts };
    } else {
      viewer = person;
    }
    await deps.slack.publishView(botToken, {
      userId: slackUserId,
      view: slackAppHomeView({
        locale,
        role: agent.role,
        botUserId: resolved.botUserId,
        channelIds,
        settingsUrl: deps.settingsUrl(agentId),
        connectUrl: deps.connectUrl,
        emoji: slackAppCan(app ?? {}, SLACK_FEATURES.quick_asks),
        viewer,
        now: now(),
      }),
    });
  };
}
