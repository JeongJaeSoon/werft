import { ApprovalInbox } from "@werft-ai/react/blocks";
import { Page } from "@werft-ai/ui";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import { NoRequests } from "./home.tsx";
import { loadError, useUnavailable } from "./sessions.tsx";

/**
 * Where everyone lands after signing in: every open request the viewer may
 * answer, sessions not shared with them included, answerable in place.
 */
export function InboxScreen() {
  const { t } = useI18n();
  const unavailable = useUnavailable();
  return (
    <Page title={t("nav.inbox")}>
      <ApprovalInbox
        source="answerable"
        layout="summary"
        title={t("home.requests.title")}
        empty={<NoRequests />}
        renderError={loadError}
        unavailable={unavailable}
        refusal={(error) => t(errorKey(error.code))}
      />
    </Page>
  );
}
