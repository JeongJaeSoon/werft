import { Link } from "@tanstack/react-router";
import type { LoginJoin, LoginProviderView } from "@werft-ai/contracts";
import {
  Alert,
  AlertDescription,
  DisabledReason,
  RefusalNote,
  RowAction,
  SettingRow,
  SettingsSection,
  Switch,
} from "@werft-ai/ui";
import { Action } from "../components/setting-action.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { sectionTarget } from "./integration-sections.tsx";

const DOES = {
  invited: "loginProviders.join.does.invited",
  open: "loginProviders.join.does.open",
  mixed: "loginProviders.join.does.mixed",
} as const;

const open = (provider: LoginProviderView) => provider.jit_role !== null;
/** Whether letting people in without an invitation would open this service. */
const canOpen = (provider: LoginProviderView) =>
  provider.allowed_domains.length > 0;

/**
 * Who may join, read off the services themselves. A service that needs an
 * invitation because it lists no domain has no say in it: neither answer
 * would change it. Null while the services still differ.
 */
export function joinOf(
  providers: readonly LoginProviderView[],
): LoginJoin | null {
  if (!providers.some(open)) return "invited";
  return providers.some((one) => !open(one) && canOpen(one)) ? null : "open";
}

/** The one switch for who may join, over the domains each service lets in. */
export function LoginJoinSettings({
  providers,
  withheld,
  saving,
  error,
  onPick,
}: {
  readonly providers: readonly LoginProviderView[];
  readonly withheld: string | undefined;
  /** The answer on its way to the server. */
  readonly saving: LoginJoin | undefined;
  readonly error: string | null;
  readonly onPick: (join: LoginJoin) => void;
}) {
  const { t } = useI18n();
  const join = saving ?? joinOf(providers);
  const pick = (next: LoginJoin) => {
    if (saving === undefined) onPick(next);
  };
  const title = t("loginProviders.join.title");
  const reason =
    withheld ??
    (join === "invited" && !providers.some(canOpen)
      ? t("loginProviders.join.noDomains")
      : undefined);
  const toggle = (
    <Switch
      aria-label={title}
      aria-busy={saving !== undefined || undefined}
      checked={join === "invited"}
      disabled={reason !== undefined}
      onCheckedChange={(on) => pick(on ? "invited" : "open")}
    />
  );
  const names = (which: (provider: LoginProviderView) => boolean) =>
    providers
      .filter(which)
      .map((one) => one.display_name)
      .join(", ");

  return (
    <SettingsSection
      {...sectionTarget("who")}
      title={t("loginProviders.join.section")}
      rows={
        <>
          <SettingRow
            title={title}
            description={t(DOES[join ?? "mixed"])}
            meta={error === null ? null : <RefusalNote>{error}</RefusalNote>}
            actions={
              join === null ? (
                <>
                  <Action
                    label={t("loginProviders.join.invited")}
                    reason={withheld}
                    busy={false}
                    onClick={() => pick("invited")}
                  />
                  <Action
                    label={t("loginProviders.join.open")}
                    reason={withheld}
                    busy={false}
                    onClick={() => pick("open")}
                  />
                </>
              ) : reason === undefined ? (
                toggle
              ) : (
                <DisabledReason reason={reason} label={title}>
                  {toggle}
                </DisabledReason>
              )
            }
          />
          {providers.map((provider) => (
            <SettingRow
              key={provider.id}
              title={t("loginProviders.join.domainsOf", {
                name: provider.display_name,
              })}
              meta={
                <span className="wrap-anywhere">
                  {provider.allowed_domains.join(", ") ||
                    t("loginProviders.domainsAny")}
                </span>
              }
              // Said before anything is picked, since a pick saves at once.
              description={
                canOpen(provider)
                  ? undefined
                  : t(
                      open(provider)
                        ? "loginProviders.jitOpen"
                        : "loginProviders.join.staysInvited",
                    )
              }
              actions={
                <RowAction asChild once={false}>
                  <Link
                    to="/settings/workspace/login/$providerId"
                    params={{ providerId: provider.id }}
                    aria-label={t("loginProviders.join.changeDomains", {
                      name: provider.display_name,
                    })}
                  >
                    {t("loginProviders.join.change")}
                  </Link>
                </RowAction>
              }
            />
          ))}
        </>
      }
    >
      {join === null ? (
        <Alert variant="amber" role="status">
          <AlertDescription>
            {t("loginProviders.join.mixed", {
              open: names(open),
              invited: names((one) => !open(one) && canOpen(one)),
            })}
          </AlertDescription>
        </Alert>
      ) : null}
    </SettingsSection>
  );
}
