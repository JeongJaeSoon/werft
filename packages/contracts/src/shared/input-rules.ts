/*
 * What a field takes, one rule for the console and the API. No zod here: the
 * web app reads this file through @werft-ai/core.
 */

/** A full host name, as a new API connection takes one. */
export const API_CONNECTION_HOST =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** An API connection's address; `port` is undefined where none was written. */
export function readAddress(
  text: string,
): { host: string; port: number | undefined } | null {
  const [, host = "", port] = /^([^:]+)(?::(\d{1,5}))?$/.exec(text) ?? [];
  if (!API_CONNECTION_HOST.test(host) || host.length > 253) return null;
  const given = port === undefined ? undefined : Number(port);
  return given === 0 || (given ?? 0) > 65_535 ? null : { host, port: given };
}

/**
 * What is kept of an address pasted whole: its host, with the port written
 * there. The user name, password, path and query may hold a secret, so they
 * are dropped, and all of it is when no host is left.
 */
export function keptAddress(text: string): string {
  const given = text.trim().toLowerCase();
  const [authority = ""] = given.replace(/^https?:\/\//, "").split(/[/\\?#]/);
  const kept = authority.slice(authority.lastIndexOf("@") + 1);
  return kept === given || readAddress(kept) !== null ? kept : "";
}

/**
 * Where GitHub sends the download of a package on to, by the registry that was
 * asked. The address it gives is signed, so no token goes along.
 */
export const PACKAGE_FILE_HOSTS: Readonly<Record<string, string>> = {
  "npm.pkg.github.com": "pkg-npm.githubusercontent.com",
  "rubygems.pkg.github.com": "rubygemsregistryv2prod.blob.core.windows.net",
};

/**
 * A whole Slack channel id (`C…`, `G…`), as a team's managing channel takes
 * one; a direct message (`D…`) is no channel.
 */
export const TEAM_SLACK_CHANNEL_ID = /^[CG][A-Z0-9]{8,63}$/;
