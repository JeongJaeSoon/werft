/** Words around a receipt: the link's text and the summary's field names. */
export const receiptKo = {
  "receipt.link": "접수 내역",
  "receipt.linkId": ", 접수 번호 ",
  "receipt.field.session": "세션",
  "receipt.field.turn": "턴",
  "receipt.field.request": "요청",
  "receipt.field.user": "사용자",
  "receipt.field.target": "대상",
  "receipt.createdAt": "접수",
  "receipt.updatedAt": " · 갱신 ",
} as const;

export const receiptEn: Record<keyof typeof receiptKo, string> = {
  "receipt.link": "Receipt",
  "receipt.linkId": ", receipt ID ",
  "receipt.field.session": "Session",
  "receipt.field.turn": "Turn",
  "receipt.field.request": "Request",
  "receipt.field.user": "User",
  "receipt.field.target": "Target",
  "receipt.createdAt": "Received",
  "receipt.updatedAt": " · Updated ",
};

export const receiptJa: Record<keyof typeof receiptKo, string> = {
  "receipt.link": "受付履歴",
  "receipt.linkId": "、受付番号 ",
  "receipt.field.session": "セッション",
  "receipt.field.turn": "ターン",
  "receipt.field.request": "リクエスト",
  "receipt.field.user": "ユーザー",
  "receipt.field.target": "対象",
  "receipt.createdAt": "受付",
  "receipt.updatedAt": " · 更新 ",
};
