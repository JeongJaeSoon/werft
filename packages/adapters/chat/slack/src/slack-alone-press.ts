import {
  SLACK_INTERACTION_ACTIONS,
  type SlackEphemeralBlockActionsPayload,
} from "@werft-ai/contracts";
import type { CodeChannelStore } from "@werft-ai/platform";
import { alonePressInCodeChannel } from "./slack-code-channel-events.ts";
import {
  createEmojiPickPress,
  isEmojiPick,
  type SlackEmojiPicker,
} from "./slack-emoji-pick.ts";
import { createHidePress, createHideWithdrawPress } from "./slack-hide-ask.ts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import { isOwnerCardAction } from "./slack-owner-card.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";

type AlonePress = (
  agentId: string,
  app: PressApp,
  payload: SlackEphemeralBlockActionsPayload,
) => Promise<SlackInteractionOutcome>;

/** A press on a message one person alone sees, by the button pressed. */
export function createAlonePress(
  host: PressHost,
  deps: Parameters<typeof createHidePress>[1] & {
    emoji?: SlackEmojiPicker;
    codeChannels?: Pick<CodeChannelStore, "isOpen">;
    /** A card of the person's own session. */
    ownerCard: AlonePress;
    /** All of the request such a card cut. */
    seeAll: AlonePress;
    /** The question about their own account. */
    accountAsk: AlonePress;
    /** The card about an address the session was refused. */
    addressAsk: AlonePress;
  },
): AlonePress {
  const hide = createHidePress(host, deps);
  const withdraw = createHideWithdrawPress(host, deps);
  const emoji = createEmojiPickPress(host, deps);
  return async (agentId, app, payload) => {
    const action = payload.actions[0]?.action_id ?? "";
    if (action === SLACK_INTERACTION_ACTIONS.hideRequest) {
      return hide(agentId, app, payload);
    }
    if (action === SLACK_INTERACTION_ACTIONS.hideWithdraw) {
      return withdraw(agentId, app, payload);
    }
    if (isEmojiPick(action)) return emoji(agentId, app, payload);
    if (action === SLACK_INTERACTION_ACTIONS.addressAsk) {
      return deps.addressAsk(agentId, app, payload);
    }
    const press =
      action === SLACK_INTERACTION_ACTIONS.permissionSeeAll
        ? deps.seeAll
        : isOwnerCardAction(action)
          ? deps.ownerCard
          : deps.accountAsk;
    return press(
      agentId,
      app,
      await alonePressInCodeChannel(deps, app, payload),
    );
  };
}
