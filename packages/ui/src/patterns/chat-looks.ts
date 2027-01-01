import { readerTimeZone, zonedDay } from "../foundations/format-timestamp.ts";

/** What a line of a chat says of itself, to stand among the others. */
export interface SpokenLine {
  readonly id: string;
  /** Who speaks in it; null for a quiet line of the record, which is nobody's. */
  readonly speaker: string | null;
  /** It stands under the speaker's name: their words, or the calls they made. */
  readonly words?: boolean;
  /** The speaker is the reader, whose own words carry no name. */
  readonly own?: boolean;
  readonly at: string;
  /** When its last part was, if later. */
  readonly until?: string;
}

export interface LineLook {
  /** Goes on from the line over it. */
  readonly gap: "run" | undefined;
  /**
   * The face, the name and the time are over it: the first words of a run, or
   * after a pause.
   */
  readonly named: boolean;
  /** The day to say over it: where it turns, and first unless that is today. */
  readonly day: string | null;
}

/** A pause after which a speaker who goes on is named again, with the time. */
const PAUSE_MS = 10 * 60_000;

/** How each line of a conversation stands, by its id. */
export function chatLooks(
  lines: readonly SpokenLine[],
  now: number = Date.now(),
): ReadonlyMap<string, LineLook> {
  const looks = new Map<string, LineLook>();
  const zone = readerTimeZone();
  const dayOf = (at: number) => zonedDay(at, zone).day;
  let day = dayOf(now);
  let speaker: string | null = null;
  let named = false;
  let last: number | null = null;
  for (const line of lines) {
    const at = Date.parse(line.at);
    // A line may stand after a later one: that turns no day back.
    const turned =
      !Number.isNaN(at) && (last === null || at >= last) && dayOf(at) !== day;
    if (turned) day = dayOf(at);
    const paused = turned || (last !== null && at - last >= PAUSE_MS);
    const runs = line.speaker !== null && line.speaker === speaker && !paused;
    if (!runs) named = false;
    looks.set(line.id, {
      gap: runs ? "run" : undefined,
      named:
        line.speaker !== null &&
        line.words === true &&
        !named &&
        line.own !== true,
      day: turned ? line.at : null,
    });
    named ||= line.words === true;
    speaker = line.speaker;
    last = Math.max(last ?? at, at, Date.parse(line.until ?? line.at));
  }
  return looks;
}
