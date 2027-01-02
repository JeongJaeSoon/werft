import { Button, ChatNotice, formatClockTime, Text } from "@werft-ai/ui";
import { Clock } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import type { ChatItem } from "./session-chat.tsx";
import type { SessionReminder } from "./session-watching.ts";
import { useBlockText } from "./text.ts";

const REMINDER_PAUSED_MESSAGES = {
  idle_exit: "session.chat.reminder.paused.idle_exit",
  drained: "session.chat.reminder.paused.drained",
  parked: "session.chat.reminder.paused.parked",
  turn_stopped: "session.chat.reminder.paused.turn_stopped",
  budget: "session.chat.reminder.paused.budget",
  repeated: "session.chat.reminder.paused.repeated",
  turned_off: "session.chat.reminder.paused.turned_off",
  paused: "session.chat.reminder.paused.paused",
  failed: "session.chat.reminder.paused.failed",
  ended: "session.chat.reminder.paused.ended",
} as const;

/**
 * A wakeup's grey line: when it comes, with the way to turn it off on the
 * newest still set, or why it went without firing.
 */
export function ReminderLine({
  item,
  onTurnOff,
}: {
  readonly item: Extract<ChatItem, { kind: "reminder" }>;
  readonly onTurnOff?: ((attemptId: string | null) => void) | undefined;
}) {
  const { t, locale } = useBlockText();
  const line = useRef<HTMLParagraphElement>(null);
  const [off, setOff] = useState(false);
  const due = formatClockTime(item.due, locale);
  if (item.state !== "next") {
    return (
      <Text variant="meta" className="text-center">
        {t("session.chat.reminder.paused")} ·{" "}
        {t(REMINDER_PAUSED_MESSAGES[item.state], { time: due })}
      </Text>
    );
  }
  return (
    <Text
      ref={line}
      tabIndex={-1}
      variant="meta"
      className="rounded-sm text-center focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2"
    >
      {t("session.chat.reminder.next", { time: due })}
      {item.live && onTurnOff && !off ? (
        <>
          {" · "}
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto px-0 text-caption"
            aria-label={t("session.chat.reminder.turnOffLabel", { time: due })}
            onClick={() => {
              onTurnOff(item.attemptId);
              setOff(true);
              // The button goes: focus stays on its line, not the page's top.
              line.current?.focus();
            }}
          >
            {t("session.chat.reminder.turnOff")}
          </Button>
        </>
      ) : null}
    </Text>
  );
}

/** "12월 15일 09:00 리마인드 …": a reminder that went to the thread. */
export function RemindedLine({
  item,
  when,
}: {
  readonly item: SessionReminder;
  readonly when: ReactNode;
}) {
  const { t } = useBlockText();
  return (
    <ChatNotice
      data-slot="session-reminded"
      mark={<Clock className="size-4" strokeWidth={1.75} aria-hidden="true" />}
      time={when}
      detail={item.text}
    >
      {t("session.chat.reminded")}
    </ChatNotice>
  );
}
