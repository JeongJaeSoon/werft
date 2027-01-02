import { ChatNotice } from "@werft-ai/ui";
import { Clock } from "lucide-react";
import type { ReactNode } from "react";
import type { SessionReminder } from "./session-watching.ts";
import { useBlockText } from "./text.ts";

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
