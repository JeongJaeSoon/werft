/**
 * A proxy variable's value with the attempt's egress report token as its
 * userinfo, which HTTP clients send to the proxy as
 * `Proxy-Authorization: Basic`. The forward proxy reads it off a request no
 * operator list allows: to ask for the session's allowed addresses, or to
 * name the attempt it turned away. A value that is not a URL, or already
 * names a user, is kept.
 */
export function proxyUrlWithReportToken(
  value: string,
  token: string | undefined,
): string {
  if (token === undefined) return value;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  if (url.username !== "" || url.password !== "") return value;
  url.username = "werft";
  url.password = token;
  return url.toString();
}
