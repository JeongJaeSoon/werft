/**
 * A request's path and query as the request record keeps them: the path as
 * sent, every query value `***`. Done here, so no query value leaves this
 * process. A few services put their secret in the path itself, and those
 * paths are masked too.
 */

/** What of each such host's path is kept; any other path keeps its first segment. */
const SECRET_PATHS: ReadonlyArray<{
  host: RegExp;
  kept: ReadonlyArray<[RegExp, string]>;
  /** The first segment is the secret itself. */
  whole?: true;
}> = [
  { host: /^hooks\.slack\.com$/, kept: [] },
  {
    host: /^(discord|discordapp)\.com$/,
    kept: [[/^(\/api(?:\/v\d+)?\/webhooks\/[^/]+)\/.+$/, "$1/***"]],
  },
  { host: /^(.+\.webhook\.office|outlook\.office)\.com$/, kept: [] },
  {
    host: /^api\.telegram\.org$/,
    kept: [[/^((?:\/file)?\/bot)[^/]+(\/.*)?$/, "$1***$2"]],
    whole: true,
  },
  {
    host: /^hooks\.zapier\.com$/,
    kept: [[/^(\/hooks\/catch\/[^/]+)\/.+$/, "$1/***"]],
  },
];

function maskedPath(host: string, path: string): string {
  const rule = SECRET_PATHS.find((entry) => entry.host.test(host));
  if (rule === undefined) return path;
  for (const [shape, kept] of rule.kept) {
    if (shape.test(path)) return path.replace(shape, kept);
  }
  if (rule.whole) return "/***";
  return path.replace(/^(\/[^/]*)\/.+$/, "$1/***");
}

/** `query` without its `?`: names and order stay; unreadable, all of it goes. */
function maskedQuery(query: string): string {
  try {
    decodeURIComponent(query);
  } catch {
    return "***";
  }
  return query
    .split("&")
    .map((pair) => {
      const at = pair.indexOf("=");
      return at < 0 ? pair : `${pair.slice(0, at)}=***`;
    })
    .join("&");
}

/** `path` as written, without its query; `sent` is the request line's target. */
export function maskedTarget(host: string, path: string, sent: string): string {
  const at = sent.indexOf("?");
  const masked = maskedPath(host.toLowerCase(), path);
  return at < 0 ? masked : `${masked}?${maskedQuery(sent.slice(at + 1))}`;
}
