import { Link } from "@tanstack/react-router";
import { formatTimestamp, Text, Link as TextLink } from "@werft-ai/ui";
import { useId } from "react";
import { FormRow, Notes } from "../components/form-row.tsx";
import { useI18n } from "../i18n/i18n.tsx";

/** How many turns the conversation runtime runs at once; nothing to change. */
export function TurnsRow({
  runtimes,
  turns,
  reportedAt,
}: {
  /** How many runtimes are there; one when the API is older than the field. */
  readonly runtimes: number;
  /** Null while no runtime has said, or the API is older than it. */
  readonly turns: number | null;
  /** When a runtime last asked; null when none is there. */
  readonly reportedAt: string | null;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const number = new Intl.NumberFormat(locale);
  return (
    <FormRow
      label={t("limits.conversationTurns.title")}
      hint={t("limits.conversationTurns.hint")}
    >
      <Notes
        id={`${id}-notes`}
        lines={
          turns === null
            ? [t("limits.conversationTurns.unknown")]
            : [
                runtimes > 1
                  ? t("limits.conversationTurns.valueOfRuntimes", {
                      runtimes: number.format(runtimes),
                      turns: number.format(turns),
                    })
                  : t("limits.conversationTurns.value", {
                      turns: number.format(turns),
                    }),
                ...(reportedAt === null
                  ? []
                  : [
                      t("limits.conversationTurns.reportedAt", {
                        at: formatTimestamp(reportedAt, locale),
                      }),
                    ]),
              ]
        }
      />
      <Text variant="meta">
        <TextLink asChild underline="always">
          <Link to="/settings/workspace/conversation-runtimes">
            {t("conversationRuntimes.title")}
          </Link>
        </TextLink>
      </Text>
    </FormRow>
  );
}
