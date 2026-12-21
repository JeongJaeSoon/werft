// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export type { JudgmentEgressStore } from "./achievement-judgment-store.ts";
export type { JudgeConnections } from "./judge-connections.ts";
export { hashJudgmentToken, JUDGMENT_TOKEN_PREFIX } from "./judgment-token.ts";
