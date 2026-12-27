/** A request that waits for a person, wherever its line is drawn. */
export const requestsKo = {
  "request.title": "{target} {verb}",
  "request.waiting": "기다리는 요청 {count}개",
  "request.until": "{at}까지",
  "request.review": "열어 보기",
  "request.deny": "거절: {request}",
  "request.allow": "허용: {request}",
  "request.reviewOf": "열어 보기: {request}",
  "request.direct": "고르거나 직접 답을 쓰세요",
  "request.directOnly": "답을 쓰세요",
} as const;
type RequestsKey = keyof typeof requestsKo;

export const requestsEn: Readonly<Record<RequestsKey, string>> = {
  "request.title": "{verb}: {target}",
  "request.waiting": "{count} requests waiting",
  "request.until": "Until {at}",
  "request.review": "Review",
  "request.deny": "Deny: {request}",
  "request.allow": "Allow: {request}",
  "request.reviewOf": "Review: {request}",
  "request.direct": "Pick one or type an answer",
  "request.directOnly": "Type an answer",
};

export const requestsJa: Readonly<Record<RequestsKey, string>> = {
  "request.title": "{verb}: {target}",
  "request.waiting": "待っているリクエスト {count}件",
  "request.until": "{at}まで",
  "request.review": "内容を見る",
  "request.deny": "拒否: {request}",
  "request.allow": "許可: {request}",
  "request.reviewOf": "内容を見る: {request}",
  "request.direct": "選ぶか、直接回答を入力",
  "request.directOnly": "回答を入力",
};
