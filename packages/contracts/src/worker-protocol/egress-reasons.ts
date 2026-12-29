/**
 * `details.reason_code` of the egress authorizer's refusal of a public
 * package registry: the session's agent has them switched off.
 */
export const EGRESS_PACKAGES_OFF_REASON = "packages_off";

/**
 * The authorizer's `reason_code` for a call to a tool in an assistant's
 * session whose question does not say, by digest, what goes into the tool: the
 * proxy asks again with that, and one that cannot is refused.
 */
export const EGRESS_TOOL_INPUT_REQUIRED_REASON = "tool_input_required";
