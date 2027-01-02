import type { UserLocale } from "../access-control/auth.ts";
import { namingTarget, type WaitNoticeSubject } from "./slack-wait-notice.ts";

/** What came of a press of [Turn on]. */
export type WaitTurnOnResult =
  | "turned_on"
  /** On again already, or the pull request is no longer the session's work. */
  | "not_off"
  | "unlinked"
  | "refused"
  | "unavailable";

/** The line of a pull request whose replies are off, over its [Turn on]. */
export const SLACK_WAIT_TURN_ON_MESSAGES: Readonly<
  Record<
    UserLocale,
    {
      off: string;
      turnOn: string;
      /** What the presser of [Turn on] alone is told. */
      told: Readonly<Record<WaitTurnOnResult, string>>;
    }
  >
> = {
  ko: {
    off: "{pr}의 자동 응답이 꺼져 있습니다. 켜면 그때부터 오는 리뷰와 CI 실패에 이어서 일합니다.",
    turnOn: "켜기",
    told: {
      turned_on:
        "자동 응답을 켰습니다. 지금부터 오는 리뷰와 CI 실패에 이어서 일합니다",
      not_off: "이미 켜져 있거나, 이 세션이 더는 맡지 않는 PR입니다",
      refused:
        "여기서는 요청한 사람만 켤 수 있습니다. 에이전트 관리자는 웹 콘솔에서 켤 수 있습니다",
      unlinked:
        "Slack 계정을 연결한 사람만 켤 수 있습니다. 웹 콘솔에서 Slack 계정을 연결해 주세요",
      unavailable: "지금은 켜지 못했습니다. 잠시 뒤 다시 눌러 주세요",
    },
  },
  ja: {
    off: "{pr} の自動対応はオフです。オンにすると、それ以降のレビューと CI の失敗に続けて対応します。",
    turnOn: "オンにする",
    told: {
      turned_on:
        "自動対応をオンにしました。これから届くレビューと CI の失敗に続けて対応します",
      not_off: "すでにオンになっているか、このセッションの担当ではない PR です",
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
    turnOn: "Turn on",
    told: {
      turned_on:
        "Auto-replies are on. The agent goes on with the reviews and CI failures that come from now on",
      not_off: "Already on, or the PR is no longer this session's work",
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
): string =>
  namingTarget(locale, subject, SLACK_WAIT_TURN_ON_MESSAGES[locale].off);
