import type { UserLocale } from "../access-control/auth.ts";
import { namingTarget, type WaitNoticeSubject } from "./slack-wait-notice.ts";

/** What came of a press of [Turn on]. */
export type WaitTurnOnResult =
  | "turned_on"
  /**
   * On again already, or its button is gone: the pull request is no longer
   * the session's work, or the session waits for a review someone asked for.
   */
  | "not_off"
  /** Off still, and the work could not go on as its asker's request now. */
  | "not_now"
  | "unlinked"
  | "refused"
  | "unavailable";

/** The line of a pull request whose replies are off, over its [Turn on]. */
export const SLACK_WAIT_TURN_ON_MESSAGES: Readonly<
  Record<
    UserLocale,
    {
      off: string;
      /** The same with no button, while a person's ask waits for a review. */
      offHeld: string;
      turnOn: string;
      /** What the presser of [Turn on] alone is told. */
      told: Readonly<Record<WaitTurnOnResult, string>>;
    }
  >
> = {
  ko: {
    off: "{pr}의 자동 응답이 꺼져 있습니다. 켜면 그때부터 오는 리뷰와 CI 실패에 이어서 일합니다.",
    offHeld:
      "{pr}의 자동 응답이 꺼져 있습니다. 부탁받은 일로 이 PR의 리뷰를 기다리고 있어서, 그 일이 끝나면 다시 켤 수 있습니다.",
    turnOn: "켜기",
    told: {
      turned_on:
        "자동 응답을 켰습니다. 지금부터 오는 리뷰와 CI 실패에 이어서 일합니다",
      not_off: "이미 켜져 있거나, 지금은 켤 수 없는 PR입니다",
      not_now:
        "지금은 이 PR의 자동 응답을 켤 수 없습니다. 할 일이 있으면 이 스레드에 적어 주세요",
      refused:
        "여기서는 요청한 사람만 켤 수 있습니다. 에이전트 관리자는 웹 콘솔에서 켤 수 있습니다",
      unlinked:
        "Slack 계정을 연결한 사람만 켤 수 있습니다. 웹 콘솔에서 Slack 계정을 연결해 주세요",
      unavailable: "지금은 켜지 못했습니다. 잠시 뒤 다시 눌러 주세요",
    },
  },
  ja: {
    off: "{pr} の自動対応はオフです。オンにすると、それ以降のレビューと CI の失敗に続けて対応します。",
    offHeld:
      "{pr} の自動対応はオフです。頼まれた作業でこの PR のレビューを待っているので、それが終わるとまたオンにできます。",
    turnOn: "オンにする",
    told: {
      turned_on:
        "自動対応をオンにしました。これから届くレビューと CI の失敗に続けて対応します",
      not_off: "すでにオンになっているか、今はオンにできない PR です",
      not_now:
        "今はこの PR の自動対応をオンにできません。頼みたいことがあれば、このスレッドに書いてください",
      refused:
        "ここでオンにできるのは依頼した人だけです。エージェント管理者はWebコンソールでオンにできます",
      unlinked:
        "オンにできるのは Slack アカウントを連携した人だけです。Webコンソールで Slack アカウントを連携してください",
      unavailable:
        "今はオンにできませんでした。しばらくしてからもう一度押してください",
    },
  },
  en: {
    off: "Auto-replies on {pr} are off. Once on, the agent goes on with the reviews and CI failures that come from then on.",
    offHeld:
      "Auto-replies on {pr} are off. The agent is waiting for a review of it that someone asked for, and they can be turned on again once that is done.",
    turnOn: "Turn on",
    told: {
      turned_on:
        "Auto-replies are on. The agent goes on with the reviews and CI failures that come from now on",
      not_off: "Already on, or not possible for this PR now",
      not_now:
        "Auto-replies on this PR cannot be turned on now. If there is something to do, say so in this thread",
      refused:
        "Only the person who asked can turn this on here. The agent's managers can in the web console",
      unlinked:
        "Only people with a linked Slack account can turn this on. Link yours in the web console",
      unavailable:
        "This could not be turned on right now. Press it again in a moment",
    },
  },
};

export const waitOffText = (
  locale: UserLocale,
  subject: WaitNoticeSubject,
  { held = false } = {},
): string =>
  namingTarget(
    locale,
    subject,
    SLACK_WAIT_TURN_ON_MESSAGES[locale][held ? "offHeld" : "off"],
  );
