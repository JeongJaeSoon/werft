import type { UserLocale } from "@werft-ai/contracts";
import type { SlackViewSeals } from "@werft-ai/platform";
import type { SlackBotApi } from "./slack-config-api.ts";

type Views = Required<Pick<SlackBotApi, "updateView">>;

/** Said in a window whose note is not one Werft signed for it. */
export const SLACK_VIEW_UNREADABLE: Readonly<Record<UserLocale, string>> = {
  ko: "이 창은 이제 쓸 수 없습니다. 창을 닫고 다시 열어 주세요",
  ja: "このウィンドウは使えなくなりました。閉じてから、もう一度開いてください",
  en: "This window can't be used anymore. Close it and open it again",
};

const asText = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * Slack, with the note of each window signed as it is filled. A window opens
 * with none: it has no id to sign for until Slack gives it one.
 */
export function slackWithSignedNotes<S extends Views>(
  slack: S,
  seals: SlackViewSeals,
): S {
  return {
    ...slack,
    async updateView(
      token: string,
      input: { viewId: string; view: Record<string, unknown> },
    ) {
      const { viewId, view } = input;
      const note = asText(view.private_metadata);
      if (note === "") return slack.updateView(token, input);
      const at = { viewId, callbackId: asText(view.callback_id) };
      return slack.updateView(token, {
        viewId,
        view: { ...view, private_metadata: await seals.seal(at, note) },
      });
    },
  };
}

/** A view as Slack sent it, with its note as it was signed; null for no such note. */
export async function withReadNote<
  V extends { id: string; callback_id: string; private_metadata: string },
>(view: V, seals: SlackViewSeals): Promise<V | null> {
  if (view.private_metadata === "") return view;
  const note = await seals.open(
    { viewId: view.id, callbackId: view.callback_id },
    view.private_metadata,
  );
  return note === null ? null : { ...view, private_metadata: note };
}
