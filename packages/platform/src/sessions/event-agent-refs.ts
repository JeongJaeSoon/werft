import type { SseEvent } from "@werft-ai/contracts";

/** The payload of the one event that names an agent's releases, else null. */
function releaseChange(event: SseEvent): Record<string, unknown> | null {
  const payload = event.data.data as Record<string, unknown> | null;
  return event.event === "system" &&
    payload?.subtype === "agent_settings_changed"
    ? payload
    : null;
}

/** The releases the events name, to ask which of them are hidden. */
export const releasesNamedIn = (events: readonly SseEvent[]): string[] =>
  events.flatMap((event) => {
    const { from, to } = releaseChange(event) ?? {};
    return [from, to].filter((id) => typeof id === "string");
  });

/** The event with the releases in `hidden` null. */
export function withoutHiddenReleases(
  event: SseEvent,
  hidden: ReadonlySet<string>,
): SseEvent {
  const payload = releaseChange(event);
  if (payload === null) return event;
  const shown = (id: unknown) =>
    typeof id === "string" && hidden.has(id) ? null : id;
  return {
    ...event,
    data: {
      ...event.data,
      data: { ...payload, from: shown(payload.from), to: shown(payload.to) },
    },
  } as SseEvent;
}
