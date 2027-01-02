/**
 * Whether this version lets Slack guests use agents at all. While closed, the
 * workspaces' stored guest setting reads as off everywhere, whatever it says;
 * no route writes it. This is the one place that reopens it, for every
 * workspace at once. Written by tests alone.
 */
export const guestUse = { open: false };
