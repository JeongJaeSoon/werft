import { createHash } from "node:crypto";
import {
  GET_PULL_REQUEST_BODY_MAX_BYTES,
  type PullRequestRead,
} from "@werft-ai/contracts";
import { maskSecrets } from "../../text-checks.ts";
import type { ForgePullRequestDetail } from "../ports/forge.ts";
import { withoutPullRequestTail } from "./pull-request-tail.ts";
import { lineRedactor } from "./pull-request-text.ts";

/** The hash `get_pull_request` answers and `update_pull_request` compares. */
export function bodySha256(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

/**
 * A pull request's title or body as a model may read it, in a task or in a
 * conversation: each line through `lineRedactor`, then the whole for a value
 * that sits on the line after its name.
 */
export function readablePullRequestText(
  raw: string,
  redact: (line: string) => string = (line) => line,
): string {
  const redactLine = lineRedactor(redact);
  return maskSecrets(
    raw
      .split("\n")
      .map((line) => redactLine(line))
      .join("\n"),
  );
}

/** What `get_pull_request` answers of a pull request as the forge holds it. */
export function pullRequestReadOf(
  read: ForgePullRequestDetail,
  redact: (line: string) => string,
): PullRequestRead {
  const { body, truncated } = readablePullRequestBody(read.body, redact);
  return {
    number: read.number,
    url: read.url,
    state: read.mergedAt !== null ? "merged" : read.state,
    title: readablePullRequestText(read.title, redact),
    body,
    body_truncated: truncated,
    body_sha256: truncated ? null : bodySha256(read.body),
    head_sha: read.headSha,
    base: read.base,
    untrusted: true,
  };
}

/**
 * A body as the model may read it: the platform's tail left out, each line
 * redacted, and at most `GET_PULL_REQUEST_BODY_MAX_BYTES` UTF-8 bytes, cut
 * between characters.
 */
export function readablePullRequestBody(
  raw: string,
  redact: (line: string) => string,
): { body: string; truncated: boolean } {
  const text = readablePullRequestText(withoutPullRequestTail(raw), redact);
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= GET_PULL_REQUEST_BODY_MAX_BYTES) {
    return { body: text, truncated: false };
  }
  let end = GET_PULL_REQUEST_BODY_MAX_BYTES;
  // A UTF-8 continuation byte is 10xxxxxx: never start the cut inside one.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return {
    body: new TextDecoder().decode(bytes.subarray(0, end)),
    truncated: true,
  };
}
