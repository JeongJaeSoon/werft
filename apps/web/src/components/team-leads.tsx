import type { TeamListItem } from "@werft-ai/contracts";

import { type Translate, useI18n } from "../i18n/i18n.tsx";
import { MemberPhoto } from "./agent-avatar.tsx";

type Leads = TeamListItem["leads"];

/** The leads' names; undefined from a server older than the field. */
export const leadNames = (t: Translate, leads: Leads) =>
  leads
    ?.map((lead) => lead.display_name ?? t("teams.directory.noName"))
    .join(", ");

/** A team's leads on one line, each behind their photo. */
export function TeamLeads({ leads }: { readonly leads: Leads }) {
  const { t } = useI18n();
  if (leads === undefined) return null;
  if (leads.length === 0)
    return (
      <span className="text-subtle-foreground">
        {t("teams.directory.noLead")}
      </span>
    );
  return leads.map((lead, at) => {
    const name = lead.display_name ?? t("teams.directory.noName");
    return (
      <span key={lead.user_id}>
        {at === 0 ? null : ", "}
        <span className="mr-1.5 inline-flex align-middle *:size-5">
          <MemberPhoto name={name} photo={lead.photo_url} />
        </span>
        {name}
      </span>
    );
  });
}
