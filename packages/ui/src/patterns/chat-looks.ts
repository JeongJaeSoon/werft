/** What a line of a chat says of itself, to stand among the others. */
export interface SpokenLine {
  readonly id: string;
  /** Who speaks in it; null for a quiet line of the record, which is nobody's. */
  readonly speaker: string | null;
  /** It is words of the speaker's, and not the calls made before them. */
  readonly words?: boolean;
  /** The speaker is the reader, whose own words carry no name. */
  readonly own?: boolean;
  readonly at: string;
  /** When its last part was, if later. */
  readonly until?: string;
  /** A quiet line that says the time itself, over what follows. */
  readonly saysTime?: boolean;
}

export interface LineLook {
  /** Goes on from the line over it, or stands right under its time. */
  readonly gap: "run" | "near" | undefined;
  /** The face and name are over it: the first words of a run. */
  readonly named: boolean;
  /** The time drawn over it, first and after a pause. */
  readonly time: string | null;
}

/** A pause after which the chat says the time again. */
const PAUSE_MS = 10 * 60_000;

/** How each line of a conversation stands, by its id. */
export function chatLooks(
  lines: readonly SpokenLine[],
): ReadonlyMap<string, LineLook> {
  const looks = new Map<string, LineLook>();
  let speaker: string | null = null;
  let named = false;
  let last: number | null = null;
  let timed = false;
  for (const line of lines) {
    const at = Date.parse(line.at);
    if (line.speaker === null) {
      looks.set(line.id, { gap: undefined, named: false, time: null });
      speaker = null;
      timed = line.saysTime === true;
      if (last !== null || timed) last = Math.max(last ?? at, at);
      continue;
    }
    const paused = !timed && (last === null || at - last >= PAUSE_MS);
    const runs = line.speaker === speaker;
    if (!runs) named = false;
    looks.set(line.id, {
      gap: paused || timed ? "near" : runs ? "run" : undefined,
      named: line.words === true && !named && line.own !== true,
      time: paused ? line.at : null,
    });
    named ||= line.words === true;
    speaker = line.speaker;
    timed = false;
    last = Math.max(at, Date.parse(line.until ?? line.at));
  }
  return looks;
}
