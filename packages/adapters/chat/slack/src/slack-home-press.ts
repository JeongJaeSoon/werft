import { randomUUID } from "node:crypto";
import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackHomeActionsPayload,
  type SlackInteractionValue,
  type SlackQuestionViewMetadata,
  type SlackViewSubmissionPayload,
  slackInteractionValueSchema,
  slackMcpAskValueSchema,
  slackNoticeText,
  slackQuestionViewMetadataSchema,
  slackRoutineValueSchema,
} from "@werft-ai/contracts";
import { FOLLOW_UP_WAKING, type SurfaceProgressLink } from "@werft-ai/platform";
import { z } from "zod";
import {
  MCP_ASK_CHOICE_ACTIONS,
  MCP_ASK_PRESS_NOTICES,
} from "./slack-account-ask.ts";
import type { SlackBotApi } from "./slack-config-api.ts";
import {
  confirmSlackPerson,
  consoleCallerOf,
  type SlackPerson,
  type SlackPersonDeps,
} from "./slack-confirmed-person.ts";
import {
  type ConfirmedPerson,
  type HomeMove,
  homeAtOf,
  type SlackHome,
} from "./slack-home.ts";
import {
  HOME_LISTS,
  SLACK_HOME_ANSWER_CALLBACK,
  SLACK_HOME_LIST_CALLBACK,
  SLACK_HOME_MESSAGES,
  slackHomeAccountsView,
  slackHomeListView,
  slackHomeNoticeView,
  slackHomePermissionView,
  slackHomeUnlinkView,
} from "./slack-home-view.ts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import { sessionUrl, slackOutboxGuard } from "./slack-outbox-render.ts";
import {
  permissionAnswerOf,
  permissionResultOf,
} from "./slack-permission-press.ts";
import type { PressApp, Pressed, PressHost } from "./slack-press-host.ts";
import { SLACK_PROMPT_MESSAGES } from "./slack-prompts.ts";
import { type WorkPressDeps, workStopNotice } from "./slack-work-stop.ts";

/** Who pressed on the Home tab, or in a window over it. */
type HomePressed = Omit<Pressed, "channelId" | "threadTs" | "say"> & {
  view: Pick<
    SlackHomeActionsPayload["view"],
    "id" | "type" | "callback_id" | "private_metadata"
  >;
  triggerId: string;
  /** The window opened for this press; null for one that needs none. */
  viewId: string | null;
};

/** The message a press was made on. */
export type PressedCard = { message: { ts: string } };

/** What the presses of a thread's own cards take, for one found from here. */
export type HomePressHost = Pick<
  PressHost,
  "ok" | "defer" | "botToken" | "localeOf" | "failed" | "handled"
> & {
  /** Fills `viewId` with the form of the question the card asks. */
  fillView(
    pressed: Pressed,
    viewId: string,
    card: PressedCard,
    value: SlackInteractionValue,
  ): Promise<SlackInteractionOutcome>;
  /** Whether the presser may answer the card's request. */
  admitOnCard(
    pressed: Pressed,
    ts: string,
    value: SlackInteractionValue,
  ): Promise<{ refused: string } | object>;
  /** A card's button pressed, judged in the thread it stands in. */
  actOn(
    pressed: Pressed,
    card: PressedCard,
    actionId: string,
    value: SlackInteractionValue,
  ): Promise<SlackInteractionOutcome>;
};

const A = SLACK_INTERACTION_ACTIONS;

/** These show a window whatever comes of them, opened before anything is read. */
const OPENS_WINDOW: ReadonlySet<string> = new Set([
  A.homeShowAll,
  A.homeAnswer,
  A.homeAccounts,
  A.homeUnlink,
]);
/** The account a window asks about unlinking, as its button names it. */
const unlinkSchema = z.object({
  p: z.enum(["slack", "github"]),
  a: z.uuid(),
});
const MOVES: ReadonlyMap<string, HomeMove["act"]> = new Map([
  [A.homeRoutinePause, "routine_pause"],
  [A.homeRoutineResume, "routine_resume"],
  [A.homeFollowUpStop, "follow_up_stop"],
] as const);
/** A button of a permission request's window, which its card has too. */
const answersRequest = (actionId: string) =>
  permissionAnswerOf(actionId, {}) !== null;

function parsed<T>(
  schema: { parse(value: unknown): T },
  raw: string | undefined,
): T | null {
  try {
    return schema.parse(JSON.parse(raw ?? ""));
  } catch {
    return null;
  }
}

/**
 * A button of the Home tab: answered at once, then the presser confirmed as
 * they were for the drawing, whatever the tab showed them. One who is not is
 * told so in a small window, and nothing is read or done for them. Work is
 * stopped and moved as the console does it for them; a request is answered as
 * on its own card, found here, not taken off the button.
 */
export function createHomePress(
  host: HomePressHost,
  deps: SlackPersonDeps & {
    home?: SlackHome;
    stops?: WorkPressDeps["stops"];
    slack: Required<Pick<SlackBotApi, "openView" | "pushView" | "updateView">>;
    outbox: {
      progressLink(sessionId: string): Promise<SurfaceProgressLink | null>;
    };
    /** The web page where a person links their accounts; empty with no console. */
    connectUrl: string;
    /** Whether a look back wakes its agent now; tests alone name another. */
    followUps?: typeof FOLLOW_UP_WAKING;
    now?: () => Date;
  },
) {
  const now = deps.now ?? (() => new Date());

  /** Over the tab, or over the window pressed in. */
  const openWindow = (
    pressed: Pick<HomePressed, "view" | "botToken" | "triggerId">,
    view: Record<string, unknown>,
  ) =>
    pressed.view.type === "modal"
      ? deps.slack.pushView(pressed.botToken, {
          triggerId: pressed.triggerId,
          view,
        })
      : deps.slack.openView(pressed.botToken, {
          triggerId: pressed.triggerId,
          view,
        });

  /** In the window this press opened, else in one of its own. */
  async function show(pressed: HomePressed, view: Record<string, unknown>) {
    try {
      if (pressed.viewId === null) await openWindow(pressed, view);
      else {
        await deps.slack.updateView(pressed.botToken, {
          viewId: pressed.viewId,
          view,
        });
      }
    } catch (error) {
      deps.logger.warn("Slack window for a press failed", {
        agent_id: pressed.agentId,
        error,
      });
    }
  }

  const say = (pressed: HomePressed, text: string, linkUrl?: string) =>
    show(pressed, slackHomeNoticeView(pressed.locale, text, linkUrl));

  const refuse = (
    pressed: HomePressed,
    kind: Exclude<SlackPerson["kind"], "confirmed">,
  ) => {
    const { refused } = SLACK_HOME_MESSAGES[pressed.locale];
    return kind === "unconfirmed"
      ? say(pressed, refused.unconfirmed)
      : say(pressed, refused.link, deps.connectUrl);
  };

  const origin = () =>
    deps.connectUrl === "" ? null : new URL(deps.connectUrl).origin;

  async function listView(
    home: SlackHome,
    pressed: HomePressed,
    person: ConfirmedPerson,
    named: string | undefined,
  ) {
    const list = HOME_LISTS.find((one) => one === named);
    if (list === undefined) return null;
    const console = origin();
    return slackHomeListView({
      locale: pressed.locale,
      list,
      work: await home.work(person, homeAtOf(pressed)),
      webUrl:
        console === null ? null : new URL("/sessions", console).toString(),
      now: now(),
    });
  }

  /** What was pressed has changed: the tab, and the list it was pressed in. */
  async function drawAgain(
    home: SlackHome,
    pressed: HomePressed,
    person: ConfirmedPerson,
  ) {
    await home.redraw(homeAtOf(pressed));
    if (pressed.view.callback_id !== SLACK_HOME_LIST_CALLBACK) return;
    const view = await listView(
      home,
      pressed,
      person,
      pressed.view.private_metadata,
    );
    if (view === null) return;
    await deps.slack.updateView(pressed.botToken, {
      viewId: pressed.view.id,
      view,
    });
  }

  /**
   * The press as one made in the thread `place`, with what it would tell the
   * presser there kept for the window here.
   */
  function inThread(
    pressed: HomePressed,
    place: { channelId: string; threadTs: string },
  ) {
    const told: { text?: string; linkUrl?: string | undefined } = {};
    const there: Pressed = {
      ...pressed,
      ...place,
      say: async (said, linkUrl) => {
        told.text = said.text;
        told.linkUrl = linkUrl;
      },
    };
    return { there, told };
  }

  /**
   * The console's own stop, as the tab drew the button by. The press came from
   * no channel, so it is judged as one from none, wherever the work stands.
   */
  async function stopWork(
    pressed: HomePressed,
    person: ConfirmedPerson,
    value: SlackInteractionValue,
  ): Promise<string> {
    const { refused } = SLACK_HOME_MESSAGES[pressed.locale];
    const link = await deps.outbox.progressLink(value.s);
    if (
      deps.stops === undefined ||
      link?.agentId !== pressed.agentId ||
      link.id !== value.r
    ) {
      await say(pressed, refused.move);
      return "refused:no_thread";
    }
    const stopped = await deps.stops.stop(
      consoleCallerOf(person, pressed.workspaceId),
      value.s,
      { idempotencyKey: `slack-stop:press:${randomUUID()}` },
    );
    if (stopped.outcome === "not_permitted") {
      await say(pressed, refused.move);
      return "refused:not_permitted";
    }
    const notice = workStopNotice(stopped);
    if (notice !== null) {
      await say(pressed, slackNoticeText(pressed.locale, notice));
    }
    return stopped.outcome === "restricted"
      ? "refused:restricted"
      : `work_${stopped.outcome}`;
  }

  /** The form of a question, or a permission request with its buttons. */
  async function openRequest(
    home: SlackHome,
    pressed: HomePressed & { viewId: string },
    value: SlackInteractionValue,
  ): Promise<string> {
    const copy = SLACK_PROMPT_MESSAGES[pressed.locale];
    const card = await home.cardOf(pressed.agentId, value);
    if (card === null) {
      await say(pressed, copy.answerOnWeb, sessionUrl(origin(), value.s));
      return "refused:no_card";
    }
    const { there, told } = inThread(pressed, card);
    let result: string;
    if (card.asked.kind === "question") {
      const filled = await host.fillView(
        there,
        pressed.viewId,
        { message: { ts: card.messageTs } },
        value,
      );
      result = filled.kind === "ok" ? filled.result : filled.kind;
    } else {
      const admitted = await host.admitOnCard(there, card.messageTs, value);
      if ("refused" in admitted) {
        result = `refused:${admitted.refused}`;
      } else {
        const metadata: SlackQuestionViewMetadata = {
          s: value.s,
          r: value.r,
          c: card.channelId,
          m: card.messageTs,
          t: card.threadTs,
          h: true,
        };
        const linkUrl = sessionUrl(origin(), value.s);
        await show(
          pressed,
          slackHomePermissionView(
            { ...card.asked, sessionId: value.s },
            metadata,
            {
              locale: pressed.locale,
              requesterSlackUserId: null,
              ...(linkUrl === undefined ? {} : { linkUrl }),
              guard: slackOutboxGuard({
                kind: "input_notice",
                channelId: card.channelId,
                conversationScope: card.conversationScope,
              }).guard,
            },
          ),
        );
        return "view_filled";
      }
    }
    if (told.text !== undefined) {
      await say(pressed, told.text, told.linkUrl);
    } else if (result.startsWith("refused")) {
      await say(pressed, copy.unavailable);
    }
    return result;
  }

  /** A button of the window a permission request is answered in. */
  async function answerRequest(
    pressed: HomePressed,
    actionId: string,
    value: SlackInteractionValue,
  ): Promise<string> {
    const metadata = parsed(
      slackQuestionViewMetadataSchema,
      pressed.view.private_metadata,
    );
    if (metadata === null || metadata.s !== value.s || metadata.r !== value.r) {
      return "ignored";
    }
    const { there, told } = inThread(pressed, {
      channelId: metadata.c,
      threadTs: metadata.t,
    });
    const outcome = await host.actOn(
      there,
      { message: { ts: metadata.m } },
      actionId,
      value,
    );
    const result = outcome.kind === "ok" ? outcome.result : outcome.kind;
    const copy = SLACK_PROMPT_MESSAGES[pressed.locale];
    const answered = permissionAnswerOf(actionId, value);
    await say(
      { ...pressed, viewId: pressed.view.id },
      told.text ??
        (result === "answered" && answered !== null
          ? copy.settled[permissionResultOf(answered)]
          : copy.already.closed),
      told.linkUrl,
    );
    return result;
  }

  async function act(
    home: SlackHome,
    pressed: HomePressed,
    person: ConfirmedPerson,
    action: { action_id: string; value?: string | undefined },
  ): Promise<string> {
    const move = MOVES.get(action.action_id);
    if (move !== undefined) {
      const value = parsed(slackRoutineValueSchema, action.value);
      if (value === null) return "ignored";
      const result = await home.move(person, homeAtOf(pressed), {
        act: move,
        id: value.t,
      });
      if (result === "refused") {
        await say(pressed, SLACK_HOME_MESSAGES[pressed.locale].refused.move);
      }
      await drawAgain(home, pressed, person);
      return `${move}:${result}`;
    }
    if (action.action_id === A.homeShowAll) {
      const view = await listView(home, pressed, person, action.value);
      if (view === null) return "ignored";
      await show(pressed, view);
      return "view_filled";
    }
    if (action.action_id === A.homeAccounts) {
      await show(
        pressed,
        slackHomeAccountsView({
          locale: pressed.locale,
          accounts: await home.accounts(person, homeAtOf(pressed)),
          connectUrl: deps.connectUrl,
        }),
      );
      return "view_filled";
    }
    if (action.action_id === A.homeUnlink) {
      const named = parsed(unlinkSchema, action.value);
      if (named === null) return "ignored";
      await show(
        pressed,
        slackHomeUnlinkView({
          locale: pressed.locale,
          provider: named.p,
          metadata: JSON.stringify(named),
          looksBack: (deps.followUps ?? FOLLOW_UP_WAKING) === "on",
        }),
      );
      return "view_filled";
    }
    if (MCP_ASK_CHOICE_ACTIONS.has(action.action_id)) {
      const chosen = parsed(slackMcpAskValueSchema, action.value);
      if (chosen === null) return "ignored";
      const result = await home.answerAccount(
        person,
        homeAtOf(pressed),
        chosen.a,
        { choice: chosen.c === "decline" ? "decline" : "use" },
      );
      if (result === "refused") {
        await say(
          pressed,
          slackNoticeText(pressed.locale, {
            message: MCP_ASK_PRESS_NOTICES.already,
          }),
        );
      }
      await drawAgain(home, pressed, person);
      return `mcp_ask:${result}`;
    }
    const value = parsed(slackInteractionValueSchema, action.value);
    if (value === null) return "ignored";
    if (action.action_id === A.homeAnswer && pressed.viewId !== null) {
      const result = await openRequest(
        home,
        { ...pressed, viewId: pressed.viewId },
        value,
      );
      if (result !== "view_filled") await home.redraw(homeAtOf(pressed));
      return result;
    }
    if (action.action_id === A.homeStopWork) {
      const result = await stopWork(pressed, person, value);
      await drawAgain(home, pressed, person);
      return result;
    }
    if (answersRequest(action.action_id)) {
      const result = await answerRequest(pressed, action.action_id, value);
      await home.redraw(homeAtOf(pressed));
      return result;
    }
    return "ignored";
  }

  /**
   * After Slack has been answered: the presser confirmed, then `run` for them,
   * or a window that says why not.
   */
  const later = (
    agentId: string,
    app: PressApp,
    payload: { team: { id: string }; user: { id: string } },
    window: Pick<HomePressed, "botToken" | "view" | "triggerId" | "viewId">,
    run: (pressed: HomePressed, person: ConfirmedPerson) => Promise<string>,
  ) =>
    host.defer(async () => {
      const at = { teamId: payload.team.id, userId: payload.user.id };
      const pressed: HomePressed = {
        ...app,
        ...at,
        ...window,
        agentId,
        locale: await host.localeOf(agentId, app, at),
      };
      let result: string;
      try {
        const person = await confirmSlackPerson(deps, {
          workspaceId: app.workspaceId,
          teamId: at.teamId,
          slackUserId: at.userId,
          botToken: window.botToken,
        });
        if (person.kind === "confirmed") {
          result = await run(pressed, person);
        } else {
          await refuse(pressed, person.kind);
          result = `refused:${person.kind}`;
        }
      } catch (error) {
        host.failed({ ...pressed, channelId: "", threadTs: "" }, error);
        await say(pressed, SLACK_NOTICE_MESSAGES[pressed.locale].failed);
        result = "failed";
      }
      host.handled(agentId, host.ok(`home:${result}`));
    });

  async function pressHome(
    agentId: string,
    app: PressApp,
    payload: SlackHomeActionsPayload,
  ): Promise<SlackInteractionOutcome> {
    const { home } = deps;
    const [action] = payload.actions;
    // A window of its own has the buttons of a card; the tab has none.
    const taken =
      action !== undefined &&
      (OPENS_WINDOW.has(action.action_id) ||
        MOVES.has(action.action_id) ||
        action.action_id === A.homeStopWork ||
        MCP_ASK_CHOICE_ACTIONS.has(action.action_id) ||
        (answersRequest(action.action_id) &&
          payload.view.callback_id === SLACK_HOME_ANSWER_CALLBACK));
    if (home === undefined || !taken) return host.ok("ignored");
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    const { view, trigger_id: triggerId } = payload;
    // The trigger lasts three seconds: a window opens before anyone is judged,
    // saying only that it loads, in the default language.
    const viewId = OPENS_WINDOW.has(action.action_id)
      ? (
          await openWindow(
            { view, botToken, triggerId },
            slackHomeNoticeView("en", SLACK_HOME_MESSAGES.en.loading),
          )
        ).viewId
      : null;
    later(
      agentId,
      app,
      payload,
      { botToken, view, triggerId, viewId },
      (pressed, person) => act(home, pressed, person, action),
    );
    return host.ok("accepted");
  }

  /**
   * The person has read what stops and unlinks. The windows close at once, so
   * only a refusal opens one; what was done shows on the tab.
   */
  async function submitUnlink(
    agentId: string,
    app: PressApp,
    payload: SlackViewSubmissionPayload,
  ): Promise<string> {
    const { home } = deps;
    const named = parsed(unlinkSchema, payload.view.private_metadata);
    if (home === undefined || named === null) return "ignored";
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return "refused:no_bot_token";
    const view = {
      id: "",
      type: "home" as const,
      callback_id: "",
      private_metadata: "",
    };
    later(
      agentId,
      app,
      payload,
      { botToken, view, triggerId: payload.trigger_id, viewId: null },
      async (pressed, person) => {
        const result = await home.unlink(person, homeAtOf(pressed), named.a);
        if (result === "refused") {
          await say(
            pressed,
            SLACK_HOME_MESSAGES[pressed.locale].refused.unlink,
          );
          await home.redraw(homeAtOf(pressed));
        }
        return `unlink:${result}`;
      },
    );
    return "accepted";
  }

  return { pressHome, submitUnlink };
}
