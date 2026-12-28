import type { WorkerEvent } from "@werft-ai/contracts";

/** Longer than any id or name an event is read by. */
const LEAST_KEPT_BYTES = 256;

export const jsonBytes = (value: unknown): number =>
  Buffer.byteLength(JSON.stringify(value));

/**
 * `event` as it is, or a long answer as events of at most `maxBytes` that
 * readers join again (`continues`): nothing of an answer is left out. As for
 * `fittedEvent`, only once its secrets are masked.
 */
export function answerParts(event: WorkerEvent, maxBytes: number) {
  if (event.event !== "assistant" || jsonBytes(event) <= maxBytes) {
    return [event];
  }
  const message = event.data.message as { content?: unknown } | undefined;
  const [block] = Array.isArray(message?.content) ? message.content : [];
  if (block?.type !== "text" || typeof block.text !== "string") return [event];
  const { masked_secrets, ...rest } = event;
  const part = (text: string, first: boolean): WorkerEvent => ({
    ...rest,
    ...(first && masked_secrets !== undefined ? { masked_secrets } : {}),
    data: {
      ...event.data,
      message: { ...message, content: [{ ...block, text }] },
      ...(first ? {} : { continues: true as const }),
    },
  });
  const room = maxBytes - jsonBytes(part("", false)) - 64;
  // Too much beside the text to be cut into parts.
  if (room < LEAST_KEPT_BYTES) return [event];
  const parts: WorkerEvent[] = [];
  for (let left: string = block.text; left !== ""; ) {
    const text = left.slice(0, startWithin(left, room));
    parts.push(part(text, parts.length === 0));
    left = left.slice(text.length);
  }
  return parts;
}

/** How much of `text` one part of `room` bytes takes. */
function startWithin(text: string, room: number): number {
  let end = Math.min(text.length, room);
  for (;;) {
    const bytes = jsonBytes(text.slice(0, end));
    if (bytes <= room) break;
    end = Math.floor((end * room) / bytes);
  }
  if (end === text.length) return end;
  // At a line's end where one is near: a reader that does not join the parts
  // then breaks no line in two.
  const line = text.lastIndexOf("\n", end - 1) + 1;
  if (line > end / 2) return line;
  return /[\uD800-\uDBFF]/.test(text.charAt(end - 1)) ? end - 1 : end;
}

/**
 * `event` in at most `maxBytes` of JSON: its long texts are cut in the middle,
 * all at one length, and the console says how much is missing there. Lists and
 * objects still too large after that become the start and end of their JSON.
 *
 * Only for an event whose secrets are already masked: one that a cut parts in
 * two would no longer be found.
 */
export function fittedEvent(event: WorkerEvent, maxBytes: number): WorkerEvent {
  let fitted = event;
  for (let keep = maxBytes * 0.9; jsonBytes(fitted) > maxBytes; keep /= 2) {
    const last = keep < LEAST_KEPT_BYTES;
    const nestedMax = last ? maxBytes / 2 : Number.POSITIVE_INFINITY;
    fitted = {
      ...event,
      data: Object.fromEntries(
        Object.entries(event.data as object).map(([key, value]) => [
          key,
          shortened(value, keep, nestedMax),
        ]),
      ),
    } as WorkerEvent;
    if (last) break;
  }
  return fitted;
}

function shortened(value: unknown, keep: number, nestedMax: number): unknown {
  if (typeof value === "string") return withoutMiddle(value, keep);
  if (value === null || typeof value !== "object") return value;
  const short = Array.isArray(value)
    ? value.map((item) => shortened(item, keep, nestedMax))
    : Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          shortened(item, keep, nestedMax),
        ]),
      );
  return jsonBytes(short) > nestedMax
    ? withoutMiddle(JSON.stringify(value), keep)
    : short;
}

function withoutMiddle(text: string, keep: number): string {
  if (jsonBytes(text) <= keep) return text;
  let side = Math.floor(Math.min(text.length, keep) / 2);
  for (;;) {
    // Half a surrogate pair is no character, and the database refuses it.
    const head = text.slice(0, side).replace(/[\uD800-\uDBFF]$/, "");
    const tail = text.slice(-side).replace(/^[\uDC00-\uDFFF]/, "");
    const bytes = jsonBytes(head) + jsonBytes(tail);
    if (bytes <= keep) {
      const left = text.length - head.length - tail.length;
      // The engine's own words for this, which the console reads, with the
      // whole length added.
      return `${head}\n... [${left} of ${text.length} characters truncated] ...\n${tail}`;
    }
    side = Math.floor((side * keep) / bytes);
  }
}
