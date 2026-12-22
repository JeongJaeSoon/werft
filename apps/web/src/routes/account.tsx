import { Page } from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";
import { LandOnHash } from "./agent-detail/placement.tsx";
import { AgentKeys, PersonalKeys } from "./api-keys.tsx";
import { LinkedAccounts } from "./linked-accounts.tsx";
import { LoginMethods } from "./login-methods.tsx";
import { LoginSessions } from "./login-sessions.tsx";
import { Preferences } from "./preferences.tsx";

/**
 * The signed-in person's own settings, the same for every role: one page, a
 * section each. A section's id is the hash its links open.
 */
export function AccountScreen() {
  const { t } = useI18n();
  return (
    <Page title={t("nav.account")} description={t("preferences.lead")}>
      <LandOnHash />
      <div className="flex flex-col gap-[var(--werft-space-section)]">
        <Preferences />
        <LinkedAccounts />
        <LoginMethods />
        <LoginSessions />
        <PersonalKeys />
        <AgentKeys />
      </div>
    </Page>
  );
}
