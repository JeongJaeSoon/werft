import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { Link as TextLink } from "@werft-ai/ui";
import { scopedKey } from "../api/queries.ts";
import { docsSiteUrl } from "../docs-site.ts";
import { useI18n } from "../i18n/i18n.tsx";

export const GOOGLE_ISSUER = "https://accounts.google.com";

/**
 * How the signed-in person shows it is them: a password if the account has
 * one, else signing in again.
 */
export function useIdentityProof(enabled = true) {
  const { t } = useI18n();
  const { client } = useWerft();
  const methods = useQuery({
    queryKey: scopedKey(client, "my-login-methods"),
    queryFn: () => unwrap(client.GET("/v1/auth/me/login-methods")),
    enabled,
    // Whether this session may change anything turns false on its own.
    staleTime: 0,
  });
  const list = methods.data?.methods;
  const current = list?.find((method) => method.current);
  const byPassword = list?.some((method) => method.kind === "password");
  return {
    methods,
    /** Undefined until the methods are read. */
    byPassword,
    /** The provider this session signed in with. */
    provider: current?.provider?.display_name ?? t("login.provider.title"),
    /**
     * Google never says when a person signed in, so signing in to it again
     * proves nothing: only a password will do.
     */
    needsPassword: byPassword === false && current?.issuer === GOOGLE_ISSUER,
  };
}

/** Where the operator reads how to make the link that creates a password. */
export function PasswordLinkDoc() {
  const { t, locale } = useI18n();
  return (
    <TextLink
      underline="always"
      href={`${docsSiteUrl(locale)}run-server/self-hosting/recover/#2-로그인-복구-sso-장애`}
      target="_blank"
      newTabLabel={t("shell.docsNewTab")}
    >
      {t("loginMethods.passwordLinkDoc")}
    </TextLink>
  );
}
