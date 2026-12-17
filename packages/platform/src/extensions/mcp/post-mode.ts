/**
 * How a result a personal MCP connection produced in a channel is posted:
 * `allow` posts it to the thread unless a check holds it for its owner
 * first, `review` holds every one for them.
 */
export type PersonalPostMode = "allow" | "review";

/** Whether the channel has a guest; `unknown` when that cannot be told. */
export type PersonalPostGuests = "absent" | "present" | "unknown";

/**
 * The one place that decides it. The owner's choice is kept only when
 * nothing asks for more: the workspace's review switch, or a channel that
 * has, or may have, a guest, turns [Allow] into review.
 */
export function personalPostMode(input: {
  chosen: PersonalPostMode;
  reviewAll: boolean;
  guests: PersonalPostGuests;
}): PersonalPostMode {
  // Callers read these from stored rows, so a value outside the types
  // (null, a newer enum) lands on review rather than on allow.
  return input.chosen === "allow" &&
    input.reviewAll !== true &&
    input.guests === "absent"
    ? "allow"
    : "review";
}
