// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export { allowedOwners, isGitHubNpmTarball } from "./egress/github-packages.ts";
export { createGitHubPackagesEgress } from "./egress/github-packages-egress.ts";
export type { MentionAnswer } from "./mentions/mention-answer.ts";
export type { ReviewAt } from "./mentions/mention-reviews.ts";
export { rsaPrivateKey } from "./service/github-app-service.ts";
export {
  createGitHubConnectionResolver,
  type GitHubConnectionResolver,
} from "./service/github-connection-resolver.ts";
export {
  githubFailureOf,
  githubUnavailable,
} from "./service/github-failure.ts";
export { githubSignatureMatches } from "./service/webhook-signature.ts";
