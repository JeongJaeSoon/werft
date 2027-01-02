import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  GitHubLinkCallbackResponse,
  SlackLinkCallbackResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  Link as TextLink,
} from "@werft-ai/ui";
import { useEffect, useRef } from "react";
import { queryKeysOf } from "../api/queries.ts";
import { refusalText, useRole } from "../auth/guard.tsx";
import { FormError } from "../components/auth-page.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { errorKey, type Translate, useI18n } from "../i18n/i18n.tsx";

export function linkRefusal(
  t: Translate,
  error: ApiError,
  provider: "slack" | "github",
  role: string | undefined,
): string {
  // The one thing these calls send is the state, which is good for a while.
  if (error.code === "BAD_REQUEST") return t("linked.expired");
  if (error.code === "LINK_TEAM_MISMATCH") {
    const team = (error.details as { workspace_name?: unknown } | null)
      ?.workspace_name;
    if (typeof team === "string") return t("linked.teamMismatch", { team });
  }
  // The shared words for these two name Slack.
  if (provider === "github" && error.code === "LINK_TAKEN")
    return t("linked.github.taken");
  if (provider === "github" && error.code === "LINK_EXISTS")
    return t("linked.github.exists");
  // Slack briefly out of reach is worth another try; linking not set up on
  // this installation never is.
  if (error.code === "BACKEND_UNAVAILABLE" && !error.retryable)
    return t("linked.unavailable");
  if (error.code === "FORBIDDEN")
    return refusalText(t, error, "account.link", role);
  return t(errorKey(error.code));
}

export interface SlackLinkSearch {
  readonly code?: string;
  readonly state?: string;
}

export function slackLinkSearch(
  search: Record<string, unknown>,
): SlackLinkSearch {
  const pick = (value: unknown) =>
    typeof value === "string" && value.length > 0 ? value : undefined;
  const code = pick(search.code);
  const state = pick(search.state);
  return { ...(code ? { code } : {}), ...(state ? { state } : {}) };
}

/**
 * Where Slack sends the browser back (the console origin plus this path). It sits
 * behind the login, so someone whose session ended signs in and lands here
 * again with the same code.
 */
export function SlackLinkCallbackScreen() {
  const search = useSearch({ from: "/authed/settings/linked-accounts/slack" });
  return <LinkCallback provider="slack" {...search} />;
}

/** Where GitHub sends the browser back: `<console>/settings/linked-accounts/github`. */
export function GitHubLinkCallbackScreen() {
  const search = useSearch({ from: "/authed/settings/linked-accounts/github" });
  return <LinkCallback provider="github" {...search} />;
}

function LinkCallback({
  provider,
  code,
  state,
}: SlackLinkSearch & { readonly provider: "slack" | "github" }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const role = useRole();
  const sent = useRef(false);

  const finish = useMutation<
    SlackLinkCallbackResponse | GitHubLinkCallbackResponse,
    ApiError
  >({
    mutationFn: () =>
      unwrap(
        client.POST(
          provider === "github"
            ? "/v1/linked-accounts/github/callback"
            : "/v1/linked-accounts/slack/callback",
          { body: { code: code ?? "", state: state ?? "" } },
        ),
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).linkedAccounts,
      });
      await navigate({
        to: "/account",
        hash: "linked-accounts",
        replace: true,
      });
    },
  });

  // Each code and state are good for one exchange.
  useEffect(() => {
    if (sent.current || !code || !state) return;
    sent.current = true;
    finish.mutate();
  }, [code, state, finish]);

  const failure =
    !code || !state
      ? t(
          provider === "github"
            ? "linked.github.cancelled"
            : "linked.cancelled",
        )
      : finish.error
        ? linkRefusal(t, finish.error, provider, role)
        : null;
  return (
    <Page
      title={t("menu.linkedAccounts")}
      breadcrumb={
        <PageBreadcrumb label={t("shell.breadcrumb")}>
          <PageBreadcrumbLink asChild>
            <Link to="/account">{t("menu.account")}</Link>
          </PageBreadcrumbLink>
        </PageBreadcrumb>
      }
    >
      {failure ? (
        <div className="flex flex-col gap-[var(--werft-space-block)]">
          <FormError>{failure}</FormError>
          <p className="m-0">
            <TextLink asChild underline="always">
              <Link to="/account" hash="linked-accounts">
                {t("linked.back")}
              </Link>
            </TextLink>
          </p>
        </div>
      ) : (
        <StatusScreen kind="loading" />
      )}
    </Page>
  );
}
