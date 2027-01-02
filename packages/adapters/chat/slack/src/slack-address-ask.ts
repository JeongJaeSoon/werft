import {
  addressAskText,
  DEFAULT_USER_LOCALE,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackAddressAskValue,
  type SlackEphemeralBlockActionsPayload,
  slackAddressAskValueSchema,
  slackNoticeSaid,
  type UserLocale,
} from "@werft-ai/contracts";
import type { SurfaceOutboxBody } from "@werft-ai/platform";
import type { CloseCard } from "./slack-close-card.ts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";
import { button } from "./slack-prompts.ts";

/**
 * Judges the presser as the console would and asks the workspace's owners for
 * the address, or joins the request there is.
 */
export type AddressAsker = {
  ask(input: {
    agentId: string;
    workspaceId: string;
    teamId: string;
    slackUserId: string;
    host: string;
    port: number;
    why: string;
  }): Promise<keyof typeof SETTLED | keyof typeof NOT_ASKED>;
};

/** What takes the card's place; the others leave it to be pressed again. */
const SETTLED = {
  asked: "addressAsked",
  asked_before: "addressAskedBefore",
  allowed: "addressAskOpen",
  blocked: "addressAskShut",
} as const;
const NOT_ASKED = {
  refused: "addressAskNoRight",
  /** The agent has no recorded refusal of it. */
  not_denied: "addressAskNotDenied",
  /** No address that an allow can name. */
  not_allowable: "addressAskNotAllowable",
  unavailable: "addressAskUnavailable",
} as const;

/** [Ask to allow], under the notice that offers it. */
export function addressAskActions(
  { address_ask: ask }: Pick<SurfaceOutboxBody, "address_ask">,
  locale: UserLocale | null | undefined,
): unknown[] {
  if (ask === undefined) return [];
  const value: SlackAddressAskValue = {
    h: ask.host,
    p: ask.port,
    w: ask.why,
  };
  return [
    {
      type: "actions",
      elements: [
        button(
          SLACK_NOTICE_MESSAGES[locale ?? DEFAULT_USER_LOCALE].addressAskSend,
          SLACK_INTERACTION_ACTIONS.addressAsk,
          JSON.stringify(value),
          "primary",
        ),
      ],
    },
  ];
}

function pressedValue(raw: string | undefined): SlackAddressAskValue | null {
  try {
    return slackAddressAskValueSchema.parse(JSON.parse(raw ?? ""));
  } catch {
    return null;
  }
}

/**
 * [Ask to allow], on a card its person alone sees. Answered at once, then the
 * asker is called once; who may ask is judged there, by who pressed.
 */
export function createAddressAskPress(
  host: PressHost,
  deps: { addresses?: AddressAsker | undefined; closeCard: CloseCard },
) {
  return async function pressAddressAsk(
    agentId: string,
    app: PressApp,
    payload: SlackEphemeralBlockActionsPayload,
  ): Promise<SlackInteractionOutcome> {
    const value = pressedValue(payload.actions[0]?.value);
    if (value === null) return host.ok("ignored");
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: payload.container.thread_ts ?? payload.container.message_ts,
    };
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    host.defer(async () => {
      const locale = await host.localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      try {
        // An asker that fails still owes the presser a word.
        const outcome =
          (await deps.addresses
            ?.ask({
              agentId,
              workspaceId: app.workspaceId,
              teamId: input.teamId,
              slackUserId: input.userId,
              host: value.h,
              port: value.p,
              why: value.w,
            })
            .catch((error: unknown) => {
              host.failed(pressed, error);
              return undefined;
            })) ?? "unavailable";
        if (outcome in NOT_ASKED) {
          const message = NOT_ASKED[outcome as keyof typeof NOT_ASKED];
          await host.tell(pressed, slackNoticeSaid(locale, { message }));
        } else {
          const tells = SETTLED[outcome as keyof typeof SETTLED];
          const text = addressAskText(locale, tells, {
            host: value.h,
            port: value.p,
          });
          await deps.closeCard(pressed, payload.response_url, { tells, text });
        }
        host.handled(agentId, host.ok(`address_ask:${outcome}`));
      } catch (error) {
        host.failed(pressed, error);
      }
    });
    return host.ok("accepted");
  };
}
