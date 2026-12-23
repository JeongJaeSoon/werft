import { Page } from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";
import { AccountProfile } from "./account-profile.tsx";
import { LandOnHash } from "./agent-detail/placement.tsx";
import { SectionNavLayout } from "./agent-detail/section-nav.tsx";
import { AgentKeys, PersonalKeys, useShowsAgentKeys } from "./api-keys.tsx";
import { LinkedAccounts } from "./linked-accounts.tsx";
import { LoginMethods } from "./login-methods.tsx";
import { LoginSessions } from "./login-sessions.tsx";
import { Preferences } from "./preferences.tsx";

/**
 * The signed-in person's own settings, the same for every role: one page, a
 * section each, with the list of them beside it. A section's id is the hash
 * its links open.
 */
export function AccountScreen() {
  const { t } = useI18n();
  const agentKeys = useShowsAgentKeys();
  return (
    <Page title={t("nav.account")} description={t("preferences.lead")}>
      <LandOnHash />
      <SectionNavLayout
        label={t("integrations.sectionNav")}
        groups={[
          {
            items: [
              { id: "preferences", label: t("nav.preferences") },
              { id: "profile", label: t("preferences.account") },
              { id: "linked-accounts", label: t("nav.linkedAccounts") },
              { id: "login-methods", label: t("nav.loginMethods") },
              { id: "login-sessions", label: t("nav.loginSessions") },
              { id: "api-keys", label: t("nav.apiKeys") },
              ...(agentKeys
                ? [{ id: "agent-keys", label: t("apiKeys.agentTitle") }]
                : []),
            ],
          },
        ]}
      >
        <Preferences />
        <AccountProfile />
        <LinkedAccounts />
        <LoginMethods />
        <LoginSessions />
        <PersonalKeys />
        {agentKeys ? <AgentKeys /> : null}
      </SectionNavLayout>
    </Page>
  );
}
