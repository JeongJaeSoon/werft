// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export {
  withAgentLine,
  withoutAgentLine,
} from "./change-request/agent-line.ts";
export { readablePullRequestText } from "./change-request/pull-request-read.ts";
export {
  breakReferences,
  cleanBody,
} from "./change-request/pull-request-text.ts";
export {
  githubWriteNotTaken,
  type PushActor,
  receiptBy,
  requireGitHubWrite,
} from "./change-request/push-decision.ts";
export type { WrittenTextCheck } from "./change-request/written-text.ts";
export { ciJobOf, ciLogTail } from "./github/ci-log.ts";
export { signBuiltinMcpGrant } from "./github/github-mcp-server.ts";
export { PULL_REQUEST_REFUSAL_ERRORS } from "./ports/pull-requests.ts";
export { judgeGiver, judgeGiverSafely } from "./tools/approval.ts";
export { hiddenFields, maskedFieldsError } from "./tools/approval-fields.ts";
export { switchedOff } from "./tools/dispatch.ts";
export {
  gitHubRefusalError,
  switchOffError,
  toolErrorOf,
} from "./tools/tool-error.ts";
