import type { WorkspaceId } from "@werft-ai/contracts";
import { createPostgresWaitListStore, type Database } from "@werft-ai/db";
import {
  type AgentIdentityStore,
  type AuthorizationPolicy,
  type Caller,
  createWaitSwitch,
  type LinkedAccountStore,
  type SecretStore,
  SessionServiceError,
  type SurfaceBindingStore,
} from "@werft-ai/platform";
import {
  authorizeSlackInput,
  type createSlackBotApi,
  slackBotToken,
  slackCallerOf,
  type WaitPress,
  type WaitTurner,
} from "./chat-slack.ts";
import { slackConnectUrl } from "./slack-shared.ts";

/**
 * What a press of [Turn off] or [Turn on] on a wait's line does: the presser
 * is judged as their message in that channel would be, and the wait turned
 * through the console's own service, as that person, with its receipt. Only a
 * press from the channel of the wait's own thread, on its own agent's app,
 * reaches it.
 */
export function slackWaitTurner(deps: {
  db: Database;
  secrets: () => SecretStore;
  botApi: Pick<ReturnType<typeof createSlackBotApi>, "userInfo">;
  authorization: AuthorizationPolicy;
  agents: AgentIdentityStore;
  links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  bindings: SurfaceBindingStore;
  channelMembers: Parameters<typeof createWaitSwitch>[0]["members"];
  consoleOrigin: string | null;
}): WaitTurner {
  const waits = createPostgresWaitListStore(deps.db);
  const turn = createWaitSwitch({
    authorization: deps.authorization,
    waits,
    members: deps.channelMembers,
  });

  /** What `turned` answers as the presser, or why they were not let. */
  async function asPresser<Result>(
    pressed: WaitPress,
    turned: (
      ...as: [Caller, WaitPress["waitId"], { inThread: boolean }]
    ) => Promise<Result>,
  ): Promise<Result | "unavailable" | "unlinked" | "refused"> {
    const wait = await waits.find(
      pressed.workspaceId as WorkspaceId,
      pressed.waitId,
    );
    if (
      wait === null ||
      wait.agentId.toLowerCase() !== pressed.agentId.toLowerCase() ||
      wait.thread?.teamId !== pressed.teamId ||
      wait.thread.channelId !== pressed.channelId
    ) {
      return "unavailable";
    }
    const botToken = await slackBotToken(
      deps.secrets(),
      pressed.workspaceId,
      pressed.slackAppId,
    );
    if (botToken === null) return "unavailable";
    const requestId = crypto.randomUUID();
    const decision = await authorizeSlackInput(deps, {
      event: {
        appId: pressed.appId,
        teamId: pressed.teamId,
        agentId: pressed.agentId,
      },
      user: await deps.botApi.userInfo(botToken, pressed.slackUserId),
      action: "session.submit",
      channel: {
        id: pressed.channelId,
        dm: pressed.channelId.startsWith("D"),
      },
      resource: { kind: "surface_binding" },
      requestId,
      connectUrl: slackConnectUrl(deps.consoleOrigin),
    });
    if (decision.status === "dropped") return "unavailable";
    const caller = slackCallerOf(decision, requestId);
    if (caller.actor?.linkedAccount === undefined) return "unlinked";
    try {
      return await turned(caller, pressed.waitId, {
        inThread: decision.decision.outcome === "allow",
      });
    } catch (error) {
      if (
        error instanceof SessionServiceError &&
        (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")
      ) {
        return "refused";
      }
      throw error;
    }
  }

  return {
    turnOff: (pressed) =>
      asPresser(pressed, async (...as) => {
        const { receipt_id, turn_goes_on } = await turn.cancel(...as);
        if (receipt_id === null) return "already_ended";
        return turn_goes_on ? "turned_off_at_work" : "turned_off";
      }),
    turnOn: (pressed) =>
      asPresser(pressed, async (...as) => {
        const { receipt_id, wait } = await turn.turnOn(...as);
        if (receipt_id !== null) return "turned_on";
        return wait.can_turn_on ? "not_now" : "not_off";
      }),
  };
}
