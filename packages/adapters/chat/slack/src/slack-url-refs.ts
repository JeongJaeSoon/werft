function isSlackUrl(url: URL): boolean {
  return (
    url.protocol === "slack:" ||
    url.hostname === "slack.com" ||
    url.hostname.endsWith(".slack.com")
  );
}

const CHANNEL_ID_IN_TEXT =
  /(?<![A-Za-z0-9])[CGD](?=[A-Z0-9]*\d)[A-Z0-9]{8,11}(?![A-Za-z0-9])/g;

// A Slack id as Slack makes them: its kind's capital, then capitals and
// digits with a digit among them. Links may write it in either case.
const channelIdOf = (value: string) =>
  /^[CGD](?=[A-Z0-9]*\d)[A-Z0-9]+$/i.test(value) ? value.toUpperCase() : null;
const teamIdOf = (value: string) =>
  /^[TE](?=[A-Z0-9]*\d)[A-Z0-9]+$/i.test(value) ? value.toUpperCase() : null;

function parsedUrl(raw: string): URL | null {
  for (const candidate of raw.includes("://") ? [raw] : [`https://${raw}`]) {
    try {
      return new URL(candidate);
    } catch {}
  }
  return null;
}

// Each well-formed %XX, as often as it was encoded; a malformed one stays
// as written and keeps none of the others from decoding.
function decoded(value: string): string {
  let text = value;
  for (let pass = 0; pass < 5; pass += 1) {
    const next = text.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    if (next === text) break;
    text = next;
  }
  return text;
}

/**
 * The channel and team ids a Slack URL names in its path or query
 * (`/archives/C…`, `/client/T…/C…`, `?team=T…&id=C…`), percent-encoded
 * or not; empty for any other URL.
 */
export function slackUrlRefs(raw: string): {
  channels: string[];
  teams: string[];
} {
  const refs = { channels: [] as string[], teams: [] as string[] };
  // Any link, a fragment included, can carry an id as bare text would, and
  // one that does not parse still shows it.
  refs.channels = decoded(raw).match(CHANNEL_ID_IN_TEXT) ?? [];
  const url = parsedUrl(raw);
  if (url === null) return refs;
  const values = [
    ...url.pathname.split("/").map(decoded),
    ...url.searchParams.values(),
  ];
  if (!isSlackUrl(url)) return refs;
  for (const value of values) {
    const channel = channelIdOf(value);
    const team = channel === null ? teamIdOf(value) : null;
    if (channel !== null) refs.channels.push(channel);
    if (team !== null) refs.teams.push(team);
  }
  refs.channels = [...new Set(refs.channels)];
  return refs;
}
