import type { NamedPerson } from "@werft-ai/contracts";
import { useI18n } from "../i18n/i18n.tsx";

/**
 * What to call the people an answer names beside its rows, by user id. Someone
 * it does not name has no entry; the screen says what they are without a name.
 */
export function usePeopleNames(
  people: readonly NamedPerson[] | undefined,
): ReadonlyMap<string, string> {
  const { t } = useI18n();
  return new Map(
    (people ?? []).map((person) => {
      const name = person.display_name ?? t("agentAdmins.unnamed");
      return [
        person.user_id,
        person.active ? name : t("agentAdmins.inactive", { name }),
      ];
    }),
  );
}
