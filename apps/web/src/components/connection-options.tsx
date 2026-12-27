import type { ConnectionOption } from "@werft-ai/contracts";
import { NativeSelectOption } from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";

/** Whether settings with a card naming `model` may run on it, as the server checks. */
export const runsModel = (
  connection: ConnectionOption,
  model: string | undefined,
): boolean => model === undefined || connection.models.includes(model);

/**
 * One option per connection: those that `fits` first. One that does not fit
 * is listed last, disabled, and says why, so a refused choice is never the
 * one picked.
 */
export function ConnectionOptions({
  connections,
  fits = () => true,
}: {
  readonly connections: readonly ConnectionOption[];
  readonly fits?: (connection: ConnectionOption) => boolean;
}) {
  const { t } = useI18n();
  const ordered = [...connections].sort(
    (a, b) => Number(!fits(a)) - Number(!fits(b)),
  );
  return ordered.map((connection) => {
    const named = t("agent.connection.option", {
      id: connection.id,
      kind: connection.kind,
    });
    return (
      <NativeSelectOption
        key={connection.id}
        value={connection.id}
        disabled={!fits(connection)}
      >
        {fits(connection)
          ? named
          : t("agent.connection.optionMismatch", { connection: named })}
      </NativeSelectOption>
    );
  });
}
