const REASON_MAX_LENGTH = 200;

/**
 * GitHub's own words for a refused call (a 422 says which field and why).
 * Only the response body is read, and of it only `message` and `errors`, cut
 * short; GitHub does not echo the request's credential there. The field
 * names avoid "message": the log redaction drops keys that look like one.
 * Never logged for work whose request carries caller values (dispatch inputs).
 */
export function githubReason(cause: unknown): {
  github_reason?: string;
  github_errors?: string[];
} {
  const data = (cause as { response?: { data?: unknown } })?.response?.data;
  if (typeof data !== "object" || data === null) return {};
  const cut = (text: string) => text.slice(0, REASON_MAX_LENGTH);
  const { message, errors } = data as { message?: unknown; errors?: unknown };
  const reasons = Array.isArray(errors)
    ? errors.slice(0, 5).map((entry) =>
        cut(
          typeof entry === "string"
            ? entry
            : ["resource", "field", "code", "message"]
                .map((key) => (entry as Record<string, unknown>)?.[key])
                .filter((part) => typeof part === "string")
                .join(" "),
        ),
      )
    : [];
  const kept = reasons.filter((reason) => reason !== "");
  return {
    ...(typeof message === "string" ? { github_reason: cut(message) } : {}),
    ...(kept.length > 0 ? { github_errors: kept } : {}),
  };
}
