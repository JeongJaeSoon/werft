// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.

export {
  type ChatNamer,
  chatTextWithoutNames,
  hasChatNotation,
  readableChatText,
  unnamedInTitle,
  withoutChannelLabels,
} from "./chat-notation.ts";
export {
  deriveSessionTitle,
  isTitleOf,
  type TitleOf,
  titlesFor,
} from "./session-title.ts";
export {
  hashTitleToken,
  type SessionTitler,
  TITLE_TOKEN_PREFIX,
  titleRequestLimits,
  titleRun,
} from "./session-titler.ts";
