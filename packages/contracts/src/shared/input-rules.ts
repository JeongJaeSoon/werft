/*
 * What a field takes, one rule for the console and the API. No zod here: the
 * web app reads this file through @werft-ai/core.
 */

/** A full host name, as a new API connection takes one. */
export const API_CONNECTION_HOST =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/**
 * A whole Slack channel id (`C…`, `G…`), as a team's managing channel takes
 * one; a direct message (`D…`) is no channel.
 */
export const TEAM_SLACK_CHANNEL_ID = /^[CG][A-Z0-9]{8,63}$/;
