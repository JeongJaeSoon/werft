export const sessionInboxKo = {
  "inbox.empty": "답을 기다리는 세션이 없습니다.",
} as const;

export const sessionInboxEn: Record<keyof typeof sessionInboxKo, string> = {
  "inbox.empty": "No session is waiting for an answer.",
};

export const sessionInboxJa: Record<keyof typeof sessionInboxKo, string> = {
  "inbox.empty": "回答を待っているセッションはありません。",
};
