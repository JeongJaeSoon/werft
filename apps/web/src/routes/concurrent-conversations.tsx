import { useQuery } from "@tanstack/react-query";
import { useWerft } from "@werft-ai/react";
import { formatTimestamp, RowList, SettingRow } from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";
import { installationConfigQuery } from "./audit-export-status.tsx";

/** How many conversations the response servers answer at once; nothing to change. */
export function ConcurrentConversations() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const config = useQuery(installationConfigQuery(client)).data;
  if (config === undefined) return null;
  const number = new Intl.NumberFormat(locale);
  // Null while no server has said; absent from an API older than the field.
  const turns = config.conversation_turns_at_once ?? null;
  const runtimes = config.conversation_runtimes ?? 1;
  const reportedAt = config.conversation_turns_reported_at ?? null;
  const lines =
    turns === null
      ? [t("limits.conversationTurns.unknown")]
      : [
          ...(runtimes > 1
            ? [
                t("limits.conversationTurns.runtimes", {
                  runtimes: number.format(runtimes),
                }),
              ]
            : []),
          ...(reportedAt === null
            ? []
            : [
                t("limits.conversationTurns.reportedAt", {
                  at: formatTimestamp(reportedAt, locale),
                }),
              ]),
        ];
  const title = t("limits.conversationTurns.title");
  return (
    <RowList variant="joined" aria-label={title}>
      <SettingRow
        title={title}
        description={t("limits.conversationTurns.hint")}
        meta={lines.join(" ")}
        status={
          turns === null
            ? undefined
            : t("limits.conversationTurns.value", {
                turns: number.format(turns),
              })
        }
      />
    </RowList>
  );
}
