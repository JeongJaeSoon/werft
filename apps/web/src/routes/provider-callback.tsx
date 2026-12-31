import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { type ApiError, CSRF_HEADER_VALUE, unwrap } from "@werft-ai/client";
import type {
  LoginProviderTestResult,
  ProvenAction,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Code,
  KeyValueList,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { AuthPage, FormError } from "../components/auth-page.tsx";
import { reasonCode, reasonKey } from "../components/refusal.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";
import {
  deletionRefusalKey,
  forgetDeletionFlow,
  readDeletionFlow,
} from "./conversation-deletion-flow.ts";
import { INVITE_FLOW_KEY } from "./invite.tsx";
import { POST_LOGIN_PATH_KEY, safeRedirect } from "./login.tsx";
import { connectRefusalKey, DIRECTORY_FLOW_KEY } from "./login-directory.tsx";
import { LINK_FLOW_KEY, LINK_REFUSALS, leaveToLink } from "./login-methods.tsx";
import { TRANSFER_FLOW_KEY, transferRefusalKey } from "./owner-transfer.ts";
import {
  createRefusalKey,
  forgetPasswordFlow,
  passwordFlowPlace,
} from "./password-create.tsx";

export interface ProviderCallbackSearch {
  readonly code?: string;
  readonly state?: string;
  readonly iss?: string;
}

export function providerCallbackSearch(
  search: Record<string, unknown>,
): ProviderCallbackSearch {
  const pick = (value: unknown) =>
    typeof value === "string" && value.length > 0 ? value : undefined;
  const code = pick(search.code);
  const state = pick(search.state);
  const iss = pick(search.iss);
  return {
    ...(code ? { code } : {}),
    ...(state ? { state } : {}),
    ...(iss ? { iss } : {}),
  };
}

function refusalKey(error: ApiError, joining: boolean): MessageKey {
  // Only a link, or an invite's sign-up, is refused for whose the account is.
  if (error.code === "ALREADY_EXISTS")
    return reasonCode(error) === "issuer_linked"
      ? "loginMethods.callback.issuer"
      : "loginMethods.callback.taken";
  if (error.code === "UNAUTHORIZED" && reasonCode(error) === "flow_elsewhere")
    return joining ? "invite.provider.elsewhere" : "login.provider.elsewhere";
  if (error.code === "UNAUTHORIZED" && reasonCode(error) === "ask_owner")
    return "login.provider.askOwner";
  if (error.code === "UNAUTHORIZED")
    // Joining from an invite does not go by the provider's address, and the
    // server does not say what it was (the invite ended meanwhile, what the
    // provider said of the account was not taken, the flow ran out): the
    // copy names the way on, not a cause.
    return joining ? "invite.provider.refused" : "login.provider.rejected";
  if (error.code === "FORBIDDEN")
    return joining ? "invite.provider.forbidden" : "login.provider.forbidden";
  // The callback route answers 404 when the provider is gone or turned off.
  if (error.code === "NOT_FOUND")
    return joining
      ? "invite.provider.unavailable"
      : "login.provider.unavailable";
  return errorKey(error.code);
}

/** Why a link did not go through, for the sign-in methods it started from. */
function linkRefusalKey(error: ApiError): MessageKey {
  if (error.code === "ALREADY_EXISTS") return refusalKey(error, false);
  if (error.code === "NOT_FOUND") return "loginMethods.error.providerOff";
  return (
    reasonKey(error, LINK_REFUSALS) ??
    // The provider's allowed domains hold for a link too: trying again
    // changes nothing.
    (error.code === "FORBIDDEN"
      ? "loginMethods.callback.domain"
      : "loginMethods.callback.failed")
  );
}

type Finished =
  | { readonly outcome: "signed_in" }
  | { readonly outcome: "linked" }
  | { readonly outcome: "directory_connected" }
  | { readonly outcome: "link_started"; readonly authorization_url: string }
  | { readonly outcome: "reauthenticated"; readonly action: ProvenAction }
  | {
      readonly outcome: "tested";
      readonly provider_id: string;
      readonly test: LoginProviderTestResult;
    };

/** What the provider answered to an owner's test, and what it would mean. */
function TestResult({ test }: { readonly test: LoginProviderTestResult }) {
  const { t } = useI18n();
  if (!test.passed)
    return (
      <>
        <Alert variant="red" role="alert">
          <AlertDescription>
            {t("loginProviders.result.failed")}
          </AlertDescription>
        </Alert>
        <KeyValueList
          variant="grid"
          stack="sm"
          items={[
            {
              label: t("loginProviders.result.reason"),
              value: <Code className="wrap-anywhere">{test.reason}</Code>,
            },
          ]}
        />
      </>
    );
  const said = (value: boolean | null) =>
    t(
      value === null
        ? "loginProviders.result.unsaid"
        : value
          ? "loginProviders.result.yes"
          : "loginProviders.result.no",
    );
  return (
    <>
      <Alert variant={test.recorded ? "default" : "amber"} role="status">
        <AlertDescription>
          {t(
            test.recorded
              ? "loginProviders.result.passed"
              : "loginProviders.result.unrecorded",
          )}
        </AlertDescription>
      </Alert>
      <KeyValueList
        variant="grid"
        stack="sm"
        items={[
          {
            label: t("loginProviders.result.subject"),
            value: <Code className="wrap-anywhere">{test.subject}</Code>,
          },
          {
            label: t("loginProviders.result.email"),
            value: test.email ?? t("loginProviders.result.unsaid"),
          },
          {
            label: t("loginProviders.result.emailVerified"),
            value: said(test.email_verified),
          },
          {
            label: t("loginProviders.result.addressOwned"),
            value: t(
              test.address_owned
                ? "loginProviders.result.addressOwned.yes"
                : "loginProviders.result.addressOwned.no",
            ),
          },
          {
            label: t("loginProviders.result.entry"),
            value: t(`loginProviders.result.entry.${test.entry}`),
          },
        ]}
      />
    </>
  );
}

/**
 * Whether the flow that came back is the one this tab left for under `key`
 * (an invite's sign-up). One started and given up leaves its mark
 * behind, and the next sign-in in the tab is not that flow.
 */
function flowStarted(key: string, state: string | undefined): boolean {
  try {
    const started = sessionStorage.getItem(key);
    return started !== null && started !== "" && started === state;
  } catch {
    return false;
  }
}

function takePostLoginPath(): string {
  try {
    const stored = sessionStorage.getItem(POST_LOGIN_PATH_KEY);
    sessionStorage.removeItem(POST_LOGIN_PATH_KEY);
    return safeRedirect(stored) ?? "/";
  } catch {
    return "/";
  }
}

/**
 * Where a login provider sends the browser back: the redirect URI registered
 * with it is this path, with the provider's id in it. The code, state and
 * `iss` go to the API as they came; the flow cookie it set at the start
 * proves this browser began the sign-in with this provider.
 */
export function ProviderCallbackScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [, leaveFor] = useLeave();
  const { providerId } = useParams({ from: "/auth/callback/$providerId" });
  const { code, state, iss } = useSearch({
    from: "/auth/callback/$providerId",
  });
  const sent = useRef(false);
  // Read once and forgotten: the next flow of this tab may be a sign-in.
  const [joining] = useState(() => flowStarted(INVITE_FLOW_KEY, state));
  const [linking] = useState(() => flowStarted(LINK_FLOW_KEY, state));
  const [transferring] = useState(() => flowStarted(TRANSFER_FLOW_KEY, state));
  const [deleting] = useState(() => readDeletionFlow(state));
  const [creating] = useState(() => passwordFlowPlace(state));
  const [connecting] = useState(() => flowStarted(DIRECTORY_FLOW_KEY, state));
  useEffect(() => {
    forgetDeletionFlow();
    try {
      sessionStorage.removeItem(INVITE_FLOW_KEY);
      sessionStorage.removeItem(LINK_FLOW_KEY);
      sessionStorage.removeItem(TRANSFER_FLOW_KEY);
      sessionStorage.removeItem(DIRECTORY_FLOW_KEY);
      forgetPasswordFlow();
    } catch {
      // Nothing to forget where nothing could be kept.
    }
  }, []);

  // A link, gone through or not, ends on the screen it started from: the
  // person is still signed in, and the login page would only send them on.
  const backToLoginMethods = useCallback(
    (refused?: MessageKey) =>
      navigate({
        to: "/account",
        hash: "login-methods",
        replace: true,
        state: (previous) => ({
          ...previous,
          loginMethodLink: {
            providerId,
            ...(refused ? { refused } : {}),
          },
        }),
      }),
    [navigate, providerId],
  );
  // The same for handing the primary owner role on.
  const backToTransfer = useCallback(
    (refused?: MessageKey) =>
      navigate({
        to: "/settings/workspace",
        hash: "danger",
        replace: true,
        state: (previous) => ({
          ...previous,
          ownerTransfer: refused ? { refused } : {},
        }),
      }),
    [navigate],
  );
  // The same for making a password, on the account or the login settings.
  const backToPassword = useCallback(
    (refused?: MessageKey) =>
      navigate({
        ...(creating === "login-settings"
          ? { to: "/settings/workspace/login" }
          : { to: "/account", hash: "login-methods" }),
        replace: true,
        state: (previous) => ({
          ...previous,
          passwordCreated: refused ? { refused } : {},
        }),
      }),
    [navigate, creating],
  );
  // The same for an administrator's consent to follow Google's accounts.
  const backToProvider = useCallback(
    (refused?: MessageKey) =>
      navigate({
        to: "/settings/workspace/login/$providerId",
        params: { providerId },
        replace: true,
        state: (previous) => ({
          ...previous,
          loginDirectory: refused ? { refused } : {},
        }),
      }),
    [navigate, providerId],
  );
  // A deletion not booked goes back to its screen, with what was chosen there.
  const backToDeletion = useCallback(
    (key: MessageKey) =>
      deleting
        ? navigate({
            to: "/sessions/hidden/$id/delete",
            params: { id: deleting.hiddenId },
            replace: true,
            state: (previous) => ({
              ...previous,
              hiddenConversations: {
                refused: {
                  key,
                  reason: deleting.reason,
                  memory: deleting.memory,
                },
              },
            }),
          })
        : undefined,
    [navigate, deleting],
  );

  const finish = useMutation<Finished, ApiError>({
    meta: { public: true },
    // A test's answer names an account; it goes when this screen does.
    gcTime: 0,
    mutationFn: async () => {
      const back = {
        code: code ?? "",
        state: state ?? "",
        ...(iss ? { iss } : {}),
      };
      if (connecting) {
        await unwrap(
          client.POST("/v1/login-providers/{id}/directory/google/finish", {
            params: { path: { id: providerId } },
            body: back,
          }),
        );
        return { outcome: "directory_connected" };
      }
      return unwrap(
        client.POST("/v1/auth/oidc/callback", {
          params: { header: { "X-Requested-With": CSRF_HEADER_VALUE } },
          body: { provider_id: providerId, ...back },
        }),
      );
    },
    onSuccess: async (answer) => {
      if (answer.outcome === "directory_connected") return backToProvider();
      // An owner's test signed nobody in: their session and what it has
      // read stand, and the answer is shown here.
      if (answer.outcome === "tested") return;
      if (answer.outcome === "linked") return backToLoginMethods();
      // They confirmed it is them; now to the provider being connected.
      if (answer.outcome === "link_started")
        return leaveFor(async () => leaveToLink(answer.authorization_url));
      if (answer.outcome === "reauthenticated") {
        const { action } = answer;
        if (action.kind === "transfer_primary_owner") return backToTransfer();
        if (action.kind === "create_password") return backToPassword();
        return navigate({
          to: "/sessions/hidden/$id",
          params: { id: action.hidden_id },
          replace: true,
          state: (previous) => ({
            ...previous,
            hiddenConversations: { booked: true },
          }),
        });
      }
      queryClient.clear();
      await navigate({ to: takePostLoginPath(), replace: true });
    },
    onError: async (error) => {
      if (linking) await backToLoginMethods(linkRefusalKey(error));
      if (transferring) await backToTransfer(transferRefusalKey(error));
      if (creating) await backToPassword(createRefusalKey(error, true));
      if (connecting) await backToProvider(connectRefusalKey(error));
      await backToDeletion(deletionRefusalKey(error, "callback"));
    },
  });
  const tested = finish.data?.outcome === "tested" ? finish.data : null;

  // The code is single use: a second POST (a re-render, StrictMode) would be
  // refused and hide the first one's answer.
  useEffect(() => {
    if (sent.current) return;
    if (code && state) {
      sent.current = true;
      finish.mutate();
    } else if (linking) {
      // The provider sent the browser back with nothing to finish with.
      sent.current = true;
      void backToLoginMethods("loginMethods.callback.cancelled");
    } else if (transferring) {
      sent.current = true;
      void backToTransfer("workspace.transfer.cancelled");
    } else if (creating) {
      sent.current = true;
      void backToPassword("loginMethods.create.cancelled");
    } else if (connecting) {
      sent.current = true;
      void backToProvider("loginDirectory.refused.cancelled");
    } else if (deleting) {
      sent.current = true;
      void backToDeletion("workspace.transfer.cancelled");
    }
  }, [
    code,
    state,
    finish,
    linking,
    backToLoginMethods,
    transferring,
    backToTransfer,
    creating,
    backToPassword,
    connecting,
    backToProvider,
    deleting,
    backToDeletion,
  ]);

  // One given up says so on the screen it goes back to, not here.
  const failure =
    (code && state) ||
    linking ||
    transferring ||
    creating ||
    connecting ||
    deleting
      ? null
      : joining
        ? "invite.provider.cancelled"
        : "login.provider.cancelled";
  if (tested)
    return (
      <AuthPage title={t("loginProviders.result.title")}>
        <TestResult test={tested.test} />
        <Text variant="sub">
          <TextLink asChild underline="always">
            <Link
              to="/settings/workspace/login/$providerId"
              params={{ providerId: tested.provider_id }}
            >
              {t("loginProviders.result.back")}
            </Link>
          </TextLink>
        </Text>
      </AuthPage>
    );
  return (
    <AuthPage title={t(joining ? "invite.title" : "login.provider.title")}>
      {failure || finish.error ? (
        <>
          <FormError>
            {t(failure ?? refusalKey(finish.error as ApiError, joining), {
              origin: window.location.origin,
            })}
          </FormError>
          <Text variant="sub">
            <TextLink asChild underline="always">
              <Link to="/login">{t("login.provider.backToLogin")}</Link>
            </TextLink>
          </Text>
        </>
      ) : (
        <StatusScreen kind="loading" />
      )}
    </AuthPage>
  );
}
