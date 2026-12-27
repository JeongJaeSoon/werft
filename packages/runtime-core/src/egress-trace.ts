/**
 * The Basic credentials that carry the attempt's egress trace ID to the
 * proxy: the user name, beside a fixed word as the password because git and
 * Python leave a user without one out. An ID of the former shape, which an
 * API of an earlier release still makes, is the password of the user `werft`.
 */
export function egressTraceCredentialsOf(traceId: string): {
  username: string;
  password: string;
} {
  return traceId.startsWith("egress-trace-")
    ? { username: traceId, password: "none" }
    : { username: "werft", password: traceId };
}

/**
 * A proxy variable's value with the attempt's egress trace ID as its
 * userinfo, which HTTP clients send to the proxy as
 * `Proxy-Authorization: Basic`. The forward proxy reads it off a request no
 * operator list allows: to ask for the session's allowed addresses, or to
 * name the attempt it turned away. A value that is not a URL, or already
 * names a user, is kept.
 */
export function proxyUrlWithTraceId(
  value: string,
  traceId: string | undefined,
): string {
  if (traceId === undefined) return value;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  if (url.username !== "" || url.password !== "") return value;
  return Object.assign(url, egressTraceCredentialsOf(traceId)).toString();
}
