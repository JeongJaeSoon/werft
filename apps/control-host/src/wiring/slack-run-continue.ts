import {
  DEFAULT_USER_LOCALE,
  ROUTINE_DIGEST_MESSAGES,
  routineLeftWork,
} from "@werft-ai/contracts";
import {
  askRoutineContinue,
  type Database,
  routineContinueLine,
  unaskRoutineContinue,
} from "@werft-ai/db";
import {
  type AgentIdentityStore,
  type AuthorizationPolicy,
  type CodeChannelJudge,
  dataBlock,
  keptFromCodeChannel,
  type LinkedAccountStore,
  type SecretStore,
  type SessionLinkStore,
  type SessionService,
  SessionServiceError,
  type SurfaceBindingStore,
} from "@werft-ai/platform";
import {
  authorizeSlackInput,
  type createSlackBotApi,
  type RunContinuer,
  slackBotToken,
  slackCallerOf,
} from "./chat-slack.ts";
import { slackConnectUrl } from "./slack-shared.ts";

const OVER = new Set(["SESSION_CLOSED", "SESSION_CLOSING", "SESSION_STOPPED"]);

/** What stands before the run's own line, which is no word of the presser's. */
const LEFT_WORK_LINE =
  "The work to go on with now, as the routine's run wrote it:";

/**
 * What a press of [Ask to continue] does: the presser is judged as their
 * message in that thread would be, and the run's session gets that message,
 * once for the run: that they ask for the work, and the run's line about it as
 * material. Only a press on the run's own line reaches it. It allows
 * no call: one that needs an approval asks for it in the session.
 */
export function slackRunContinuer(deps: {
  db: Database;
  secrets: () => SecretStore;
  botApi: Pick<ReturnType<typeof createSlackBotApi>, "userInfo">;
  authorization: AuthorizationPolicy;
  agents: AgentIdentityStore;
  links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  bindings: SurfaceBindingStore;
  sessions: Pick<SessionService, "appendMessage">;
  threads: Pick<SessionLinkStore, "find">;
  codeChannels: CodeChannelJudge;
  consoleOrigin: string | null;
}): RunContinuer {
  return {
    async continue(pressed) {
      const line = await routineContinueLine(deps.db, pressed.runId);
      if (
        line === null ||
        line.workspaceId.toLowerCase() !== pressed.workspaceId.toLowerCase() ||
        line.agentId.toLowerCase() !== pressed.agentId.toLowerCase() ||
        line.channelId !== pressed.channelId ||
        line.threadTs !== pressed.threadTs ||
        line.ts !== pressed.messageTs
      ) {
        return { result: "unavailable" };
      }
      const botToken = await slackBotToken(
        deps.secrets(),
        pressed.workspaceId,
        pressed.slackAppId,
      );
      if (botToken === null) return { result: "unavailable" };
      const requestId = crypto.randomUUID();
      const decision = await authorizeSlackInput(deps, {
        event: {
          appId: pressed.appId,
          teamId: pressed.teamId,
          agentId: pressed.agentId,
        },
        user: await deps.botApi.userInfo(botToken, pressed.slackUserId),
        action: "session.submit",
        channel: { id: pressed.channelId, dm: false },
        resource: { kind: "surface_binding" },
        requestId,
        connectUrl: slackConnectUrl(deps.consoleOrigin),
      });
      if (decision.status === "dropped") return { result: "unavailable" };
      const caller = slackCallerOf(decision, requestId);
      if (caller.actor?.linkedAccount === undefined) {
        return { result: "unlinked" };
      }
      const { userId } = caller.actor;
      if (userId === null) {
        return { result: "refused" };
      }
      const link = await deps.threads.find(
        line.installationId,
        `${line.channelId}:${line.threadTs}`,
      );
      if (link?.sessionId !== line.sessionId) return { result: "over" };
      const kept = await keptFromCodeChannel(
        deps.codeChannels,
        {
          linkId: link.id,
          channelId: link.channelId,
          threadTs: link.threadId,
        },
        line,
      );
      if (kept !== false) {
        return { result: kept === "unknown" ? "unavailable" : "moved" };
      }
      const locale = line.body.locale ?? DEFAULT_USER_LOCALE;
      const words = ROUTINE_DIGEST_MESSAGES[locale];
      const { slackUserId } = pressed;
      const asked = await askRoutineContinue(deps.db, pressed.runId, {
        userId,
        slackUserId,
        over: words.continued(`<@${slackUserId}>`),
      });
      if (!asked) return { result: "taken" };
      const work = routineLeftWork(locale, line.body.text ?? "");
      try {
        await deps.sessions.appendMessage(caller, line.sessionId, {
          idempotencyKey: `routine_continue:${pressed.runId}`,
          body: {
            message: `${words.request}\n\n${LEFT_WORK_LINE}\n${dataBlock(work)}`,
            mode: "enqueue",
          },
        });
      } catch (error) {
        // Not known to be refused: it may be in the session, and only the
        // presser's own next press is told apart from a second message.
        if (!(error instanceof SessionServiceError)) throw error;
        await unaskRoutineContinue(deps.db, pressed.runId, userId);
        if (error.code === "FORBIDDEN" || error.code === "NOT_FOUND") {
          return { result: "refused" };
        }
        return { result: OVER.has(error.code) ? "over" : "unavailable" };
      }
      return { result: "continued" };
    },
  };
}
