import { randomBytes } from "node:crypto";
import type { EffectiveGitHubPolicy } from "@werft-ai/contracts";

/** A session on its release's pin, as the resolver answers it. */
export function releasePolicy(
  settings: EffectiveGitHubPolicy["settings"],
): EffectiveGitHubPolicy {
  return {
    source: "release",
    settings,
    agentSettingsRevision: null,
    currentRepositories: null,
    startActionsAllow: null,
    enabledAtStart: true,
    pushAttached: "allow",
  };
}

/** A session on its agent's settings row, as the resolver answers it. */
export function agentPolicy(
  settings: EffectiveGitHubPolicy["settings"],
  options: {
    revision?: number;
    pushAttached?: EffectiveGitHubPolicy["pushAttached"];
  } = {},
): EffectiveGitHubPolicy {
  return {
    source: "agent",
    settings,
    agentSettingsRevision: options.revision ?? 1,
    currentRepositories: null,
    startActionsAllow: null,
    enabledAtStart: true,
    pushAttached: options.pushAttached ?? "allow",
  };
}

/** A GitHub OAuth client secret's shape, made per run, never written into a file. */
export function fakeGitHubClientSecret(): string {
  return randomBytes(20).toString("hex");
}
