import type { TeamListItem } from "@werft-ai/contracts";

import { type Translate, useI18n } from "../i18n/i18n.tsx";
import { MemberPhoto } from "./agent-avatar.tsx";

type Managers = TeamListItem["managers"];

/** The managers' names; undefined from a server older than the field. */
export const managerNames = (t: Translate, managers: Managers) =>
  managers
    ?.map((manager) => manager.display_name ?? t("teams.directory.noName"))
    .join(", ");

/** A team's managers on one line, each behind their photo. */
export function TeamManagers({ managers }: { readonly managers: Managers }) {
  const { t } = useI18n();
  if (managers === undefined) return null;
  if (managers.length === 0)
    return (
      <span className="text-subtle-foreground">
        {t("teams.directory.noLead")}
      </span>
    );
  return managers.map((manager, at) => {
    const name = manager.display_name ?? t("teams.directory.noName");
    return (
      <span key={manager.user_id}>
        {at === 0 ? null : ", "}
        <span className="mr-1.5 inline-flex align-middle *:size-5">
          <MemberPhoto name={name} photo={manager.photo_url} />
        </span>
        {name}
      </span>
    );
  });
}
