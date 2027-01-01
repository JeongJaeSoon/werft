import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  // A proposal's second button, the line it leaves in the thread (its {person}
  // the one who pressed, its {bot} the bot to mention), the line added when
  // that is undone, and what the presser alone is told when nothing changed.
  listenMentionOnly: "이 채널에서는 부를 때만 답",
  listenUndo: "되돌리기",
  listenChanged:
    "{person} 님이 이 채널을 '부를 때만 답'으로 바꿨어요. 이제 이 채널에서는 먼저 제안하지 않아요. {bot}에게 말을 걸면 그대로 답할게요.",
  listenUndone: "{person} 님이 되돌렸어요 · 이 채널에서 다시 먼저 제안해요",
  listenUndoneAgentOff:
    "{person} 님이 되돌렸어요 · 에이전트의 먼저 제안하기가 꺼져 있어 제안은 나가지 않아요",
  listenNoRight: "에이전트 관리자나 워크스페이스 오너만 바꿀 수 있어요.",
  listenAlready: "이 채널에서는 이미 먼저 제안하지 않아요",
  listenUndoAlready: "이 채널의 설정이 이미 바뀌어 있어서 되돌릴 것이 없어요",
  listenUndoShared:
    "다른 조직에 공유했거나 초대 중인 채널이라 여기서는 되돌릴 수 없어요",
  listenUnavailable:
    "지금은 채널 설정을 바꾸지 못했어요. 잠시 뒤 다시 눌러 주세요",
} as const;

export const SLACK_LISTEN_NOTICES: Record<
  UserLocale,
  Record<keyof typeof ko, string>
> = {
  ko,
  ja: {
    listenMentionOnly: "このチャンネルでは呼ばれた時だけ答える",
    listenUndo: "元に戻す",
    listenChanged:
      "{person}さんがこのチャンネルを「呼ばれた時だけ答える」に変えました。ここでは先に提案しません。{bot}と呼べばこれまで通り答えます。",
    listenUndone:
      "{person}さんが元に戻しました · このチャンネルでまた先に提案します",
    listenUndoneAgentOff:
      "{person}さんが元に戻しました · エージェントの先に提案する設定がオフのため、提案は出ません",
    listenNoRight:
      "エージェント管理者かワークスペースオーナーだけが変えられます。",
    listenAlready: "このチャンネルでは、すでに先に提案しない設定です",
    listenUndoAlready:
      "このチャンネルの設定はすでに変わっているため、元に戻すものがありません",
    listenUndoShared:
      "他の組織と共有中、または招待中のチャンネルのため、ここでは元に戻せません",
    listenUnavailable:
      "今はチャンネルの設定を変更できませんでした。しばらくしてからもう一度押してください",
  },
  en: {
    listenMentionOnly: "Only answer when mentioned here",
    listenUndo: "Undo",
    listenChanged:
      "{person} set this channel to \"only when mentioned\". I won't suggest things here first. Mention {bot} and I'll answer as before.",
    listenUndone: "{person} changed it back · I'll suggest things here again",
    listenUndoneAgentOff:
      "{person} changed it back · Speaking first is off for this agent, so no suggestions will go out",
    listenNoRight:
      "Only an agent manager or a workspace owner can change this.",
    listenAlready: "I already don't suggest things first in this channel",
    listenUndoAlready:
      "This channel's setting has already changed, so there is nothing to change back",
    listenUndoShared:
      "This channel is shared with another organization or has a pending invitation to one, so it can't be changed back here",
    listenUnavailable:
      "I couldn't change this channel's setting just now. Press again in a moment",
  },
};
