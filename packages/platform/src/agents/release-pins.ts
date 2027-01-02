import {
  type AgentGitHub,
  type AgentRelease,
  storedAgentGitHubSchema,
  storedGitHubFeatures,
} from "@werft-ai/contracts";

/**
 * The active release's pin as a new release carries it: without a switch
 * this build does not know, which the ceiling check would refuse and an
 * earlier build could not read. Such a switch only grants, so this narrows.
 */
export function carriedPin(
  pin: AgentRelease["policy_pins"]["github"],
): (AgentGitHub & { push_approval?: boolean | undefined }) | undefined {
  return pin === undefined ? undefined : storedAgentGitHubSchema.parse(pin);
}

/**
 * A pin as a release stores it. The retired `push_approval` is kept as
 * stored on a carried pin (on, it still refuses pushes) and written `false`
 * otherwise, so an image from before it was retired, which requires the key,
 * reads the pin as this one does; so it is with the retired switch
 * (`storedGitHubFeatures`).
 */
export function storedPin(
  pin: AgentGitHub & { push_approval?: boolean | undefined },
) {
  return {
    push_approval: false,
    ...pin,
    features: storedGitHubFeatures(pin.features),
  };
}
