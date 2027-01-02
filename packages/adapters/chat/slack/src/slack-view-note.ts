import type { UserLocale } from "@werft-ai/contracts";
import type { ViewNoteSeals } from "@werft-ai/platform";
import type { SlackBotApi } from "./slack-config-api.ts";

type Views = Required<Pick<SlackBotApi, "updateView">>;

/** Said in a window whose note is not one Werft signed for it. */
export const SLACK_VIEW_UNREADABLE: Readonly<Record<UserLocale, string>> = {
  ko: "이 창은 이제 쓸 수 없습니다. 창을 닫고 다시 열어 주세요.",
  ja: "このウィンドウは使えなくなりました。閉じてから、もう一度開いてください。",
  en: "This window can't be used anymore. Close it and open it again.",
};

const asText = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * Slack, with the note of each window signed as it is filled. A window opens
 * with none: it has no id to sign for until Slack gives it one. The seal is the
 * window's `external_id`, and the note stays what it is without one: a release
 * that knows of no seal takes what is pressed in the window.
 */
export function slackWithSignedNotes<S extends Views>(
  slack: S,
  seals: ViewNoteSeals,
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
        view: { ...view, external_id: await seals.seal(at, note) },
      });
    },
  };
}

/** Whether the view, as Slack sent it, has no note or one signed for it. */
export async function noteIsItsOwn(
  view: {
    id: string;
    callback_id: string;
    private_metadata: string;
    external_id: string;
  },
  seals: ViewNoteSeals,
): Promise<boolean> {
  return (
    view.private_metadata === "" ||
    seals.holds(
      { viewId: view.id, callbackId: view.callback_id },
      view.private_metadata,
      view.external_id,
    )
  );
}
