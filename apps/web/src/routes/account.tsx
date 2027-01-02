import { Page } from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";
import { PartSections } from "../menu/parts.tsx";
import { AccountProfile } from "./account-profile.tsx";
import { LandOnHash } from "./agent-detail/placement.tsx";
import { AgentKeys, PersonalKeys, useShowsAgentKeys } from "./api-keys.tsx";
import { LinkedAccounts } from "./linked-accounts.tsx";
import { LoginMethods } from "./login-methods.tsx";
import { LoginSessions } from "./login-sessions.tsx";
import { Preferences } from "./preferences.tsx";
import { SECTIONS } from "./workspace-settings.tsx";

/**
 * The signed-in person's own settings, the same for every role: one page, a
 * section each. A section's id is the hash its links open.
 */
export function AccountScreen() {
  const { t } = useI18n();
  const agentKeys = useShowsAgentKeys();
  return (
    <Page title={t("menu.account")}>
      <LandOnHash />
      <div className={SECTIONS}>
        <PartSections
          sections={[
            ["preferences", <Preferences key="preferences" />],
            ["profile", <AccountProfile key="profile" />],
            ["linked-accounts", <LinkedAccounts key="linked" />],
            ["login-methods", <LoginMethods key="methods" />],
            ["login-sessions", <LoginSessions key="sessions" />],
            ["api-keys", <PersonalKeys key="keys" />],
            ...(agentKeys
              ? [["agent-keys", <AgentKeys key="agent" />] as const]
              : []),
          ]}
        />
      </div>
    </Page>
  );
}
