import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  type ApiError,
  CSRF_HEADER_VALUE,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import { acceptInviteStep } from "@werft-ai/core/forms";
import {
  forgetDrafts,
  formAlerts,
  submitStep,
  useStepForm,
  useStepper,
  useWerft,
} from "@werft-ai/react";
import {
  Button,
  buttonVariants,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  RefusalNote,
  Stepper,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useEffect, useId, useState } from "react";
import { loginMethodsQuery, viewerQuery } from "../api/queries.ts";
import {
  DISPLAY_NAME_MAX,
  INVITE_TOKEN_LENGTH,
  PASSWORD_MIN_LENGTH,
} from "../auth/limits.ts";
import { AuthActions, AuthPage } from "../components/auth-page.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { reasonCode } from "../components/refusal.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { StepHeading, useStepMoved } from "../components/step-heading.tsx";
import { FunnelResetNotice, useFunnel } from "../funnel/tanstack-funnel.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";
import { POST_LOGIN_PATH_KEY } from "./login.tsx";

/**
 * Redeeming an invite link. What it is for is asked before anything is shown,
 * signed in or not; whether the address already has an account is not said,
 * so the form takes a password either
 * way: an existing account proves itself with it, a new one is created with
 * it. Only the server's answer says which happened.
 */
export function InviteScreen() {
  const { t } = useI18n();
  const token = useLocation({
    select: ({ hash }) => new URLSearchParams(hash).get("token") ?? "",
  });
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const viewer = useQuery(viewerQuery(client));

  const logout = useMutation<unknown, ApiError>({
    meta: { public: true },
    mutationFn: () =>
      unwrap(client.POST("/v1/auth/logout")).catch((error: unknown) => {
        if (!isApiError(error, "UNAUTHORIZED")) throw error;
      }),
    onSuccess: () => {
      queryClient.clear();
      forgetDrafts();
    },
  });

  // The server calls a link cut short or made up an invalid request, so its
  // length is checked here.
  const wellFormed =
    token.length >= INVITE_TOKEN_LENGTH.min &&
    token.length <= INVITE_TOKEN_LENGTH.max;
  // The link's value stays out of the variables and the query keys.
  const check = useMutation<Invited, ApiError>({
    meta: { public: true },
    mutationFn: () =>
      unwrap(client.POST("/v1/invites/check", { body: { token } })),
  });
  const { mutate } = check;
  useEffect(() => {
    if (token && wellFormed) mutate();
  }, [token, wellFormed, mutate]);

  if (!wellFormed || check.error?.status === 410) return <InviteUnusable />;

  let body: ReactNode;
  if (check.error) {
    body = (
      <StatusScreen
        kind="error"
        detail={errorKey(check.error.code)}
        onRetry={() => mutate()}
      />
    );
  } else if (!check.data || viewer.isPending) {
    body = <StatusScreen kind="loading" />;
  } else if (viewer.error) {
    body = (
      <LoadFailure error={viewer.error} onRetry={() => void viewer.refetch()} />
    );
  } else if (viewer.data) {
    // One workspace per installation, and an invite is never a member's own.
    return (
      <AuthPage
        status="invite-member"
        title={t("invite.member.title")}
        description={t("invite.member.body", {
          email: viewer.data.user?.email ?? "",
          invited: check.data.email_hint,
        })}
      >
        <AuthActions>
          <Link className={buttonVariants()} to="/">
            {t("invite.member.home")}
          </Link>
          <Button
            type="button"
            variant="outline"
            disabled={logout.isPending}
            once={true}
            onClick={() => logout.mutate()}
          >
            {t("invite.member.switch")}
          </Button>
        </AuthActions>
        {logout.error ? (
          <RefusalNote>
            {t("common.logoutFailed")} {t(errorKey(logout.error.code))}
          </RefusalNote>
        ) : null}
      </AuthPage>
    );
  } else return <AcceptFlow key={token} token={token} invited={check.data} />;

  return <AuthPage title={t("invite.title")}>{body}</AuthPage>;
}

type Invited = {
  readonly workspace_name: string;
  readonly email_hint: string;
};

/** One page for every invite that cannot be accepted, whatever the cause. */
function InviteUnusable() {
  const { t } = useI18n();
  return (
    <AuthPage
      status="invite-unusable"
      alert
      title={t("invite.unusable.title")}
      description={t("invite.unusable.body")}
    >
      <AuthActions>
        <Link className={buttonVariants()} to="/login">
          {t("invite.login")}
        </Link>
      </AuthActions>
    </AuthPage>
  );
}

type Account = "existing" | "new";

type AcceptSteps = {
  account: { account?: Account };
  password: { account: Account };
};

const isObject = (data: unknown): data is AcceptSteps["account"] =>
  typeof data === "object" && data !== null;
const hasAccount = (data: unknown): data is AcceptSteps["password"] =>
  isObject(data) &&
  ((data as { account?: unknown }).account === "existing" ||
    (data as { account?: unknown }).account === "new");

const inviteGone = (error: unknown) =>
  isApiError(error, "INVITE_EXPIRED") || isApiError(error, "INVITE_USED");

/** The refusal of an invite's password while passwords are closed. */
const passwordClosed = (error: unknown) =>
  isApiError(error, "FORBIDDEN") &&
  reasonCode(error) === "password_login_closed";

/*
 * Which account the reader says they have only shapes the form (autofill, the
 * name field); the request is the same either way. The password never goes
 * into the flow's stored input, so a reload on the second step asks for it
 * again.
 */
function AcceptFlow({
  token,
  invited,
}: {
  readonly token: string;
  readonly invited: Invited;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const funnel = useFunnel<AcceptSteps>({
    id: "accept",
    initial: { step: "account", context: {} },
    steps: {
      account: { guard: isObject },
      password: { guard: hasAccount },
    },
  });
  const stepper = useStepper({
    steps: [
      { id: "account", label: t("invite.step.account") },
      { id: "password", label: t("invite.step.password") },
    ],
    currentStepId: funnel.step,
    onStepSelect: () => void funnel.history.back(),
  });
  const moved = useStepMoved(funnel.step);
  const methods = useQuery(loginMethodsQuery(client));
  // Whether the keyboard has been in the steps: only then is there a place
  // to hand it on from when they give way.
  const [touched, setTouched] = useState(false);
  const [retried, setRetried] = useState(false);
  const closedId = useId();
  // Kept apart from the mutation, which is reset so the password goes too.
  const [ended, setEnded] = useState(false);

  const accept = useMutation<
    unknown,
    ApiError,
    { password: string; display_name?: string | undefined }
  >({
    // A 401 here is a wrong password, not an ended session.
    meta: { public: true },
    // The variables hold the password; keep it nowhere once the attempt ends.
    gcTime: 0,
    mutationFn: ({ password, display_name }) =>
      unwrap(
        client.POST("/v1/invites/accept", {
          params: { header: { "X-Requested-With": CSRF_HEADER_VALUE } },
          body: { token, password, ...(display_name ? { display_name } : {}) },
        }),
      ),
    onSuccess: async () => {
      queryClient.clear();
      await navigate({ to: "/" });
    },
  });

  const send = async (values: Parameters<typeof accept.mutateAsync>[0]) => {
    try {
      await accept.mutateAsync(values);
    } catch (error) {
      // Detach the observer so gcTime 0 drops the failed attempt.
      accept.reset();
      if (inviteGone(error)) setEnded(true);
      // Passwords were closed and this page had not heard: ask again, so the
      // steps give way to the providers.
      else if (passwordClosed(error)) void methods.refetch();
      throw error;
    }
  };

  const signUp = useProviderStart(token, () => setEnded(true));

  if (ended) return <InviteUnusable />;
  const title = t("invite.invited.title", {
    workspace: invited.workspace_name,
  });
  const forWhom = t("invite.invited.email", { email: invited.email_hint });
  // While passwords are closed an invite sets none, whoever it is for: the
  // providers are the only way in, at whichever step the answer arrived.
  if (methods.data?.password === "emergency_only") {
    return (
      <AuthPage title={title} description={forWhom}>
        {/* Taking the place of steps someone was in, it takes the keyboard
            their field gave up and is read with its reason. */}
        <StepHeading
          // Mounted again when a retry brought providers, to take focus anew.
          key={String(retried)}
          focus={touched || retried}
          describedBy={closedId}
        >
          {t("invite.closed.title")}
        </StepHeading>
        <p className="m-0" id={closedId}>
          {t("invite.closed.intro")}
        </p>
        {methods.data.providers.length === 0 ? (
          // The two lists are read apart, so this one can be a moment behind.
          <>
            <Text variant="sub">{t("invite.closed.noProvider")}</Text>
            <Button
              type="button"
              variant="outline"
              disabled={methods.isFetching}
              onClick={async () => {
                const { data } = await methods.refetch();
                // This button goes with the notice, for the providers or for
                // the steps of passwords opened again: what comes takes over.
                if (
                  data &&
                  (data.providers.length > 0 ||
                    data.password !== "emergency_only")
                )
                  setRetried(true);
              }}
            >
              {t("common.retry")}
            </Button>
          </>
        ) : (
          <ProviderSignUp {...signUp} lead />
        )}
      </AuthPage>
    );
  }

  return (
    <AuthPage
      title={title}
      description={
        <>
          {forWhom}
          {funnel.step === "account" ? (
            <span className="mt-2 block">{t("invite.intro")}</span>
          ) : null}
        </>
      }
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the handler only watches focus from the controls inside */}
      <div className="contents" onFocus={() => setTouched(true)}>
        <FunnelResetNotice funnel={funnel} />
        <Stepper label={t("invite.steps")} {...stepper} />
        <funnel.Render
          account={({ history }) => (
            <>
              <AccountStep
                focus={moved || retried}
                // The page is on its way to a provider: not to a password too.
                held={signUp.held}
                onPick={(account) => void history.push("password", { account })}
              />
              <ProviderSignUp {...signUp} />
            </>
          )}
          password={({ context, history }) => (
            <PasswordStep
              account={context.account}
              focus={moved || retried}
              pending={accept.isPending}
              send={send}
              onBack={() => void history.back()}
            />
          )}
        />
      </div>
    </AuthPage>
  );
}

function AccountStep({
  focus,
  held,
  onPick,
}: {
  readonly focus: boolean;
  readonly held: boolean;
  readonly onPick: (account: Account) => void;
}) {
  const { t } = useI18n();
  const questionId = useId();
  return (
    <section className="flex flex-col gap-3" aria-labelledby={questionId}>
      <StepHeading focus={focus} id={questionId}>
        {t("invite.account.question")}
      </StepHeading>
      <Button type="button" disabled={held} onClick={() => onPick("existing")}>
        {t("invite.account.existing")}
      </Button>
      <Button
        type="button"
        variant="outline"
        disabled={held}
        onClick={() => onPick("new")}
      >
        {t("invite.account.new")}
      </Button>
    </section>
  );
}

/**
 * The `state` of the sign-up this tab left for, so that a refused callback
 * knows it was joining from an invite. The invite's token is not kept.
 */
export const INVITE_FLOW_KEY = "ap.inviteFlow";

/**
 * Starting to join with a provider's account in place of a password. The
 * start binds the flow to this invite and spends nothing; the callback makes
 * the account, with the invite's address and role. The flow calls it, above
 * its steps, so the account choices are held with the provider buttons.
 */
function useProviderStart(token: string, onEnded: () => void) {
  const { client } = useWerft();
  const [held, leaveFor] = useLeave();

  // The variables are the provider's id alone: the token stays out of them.
  const start = useMutation<void, ApiError, string>({
    meta: { public: true },
    mutationFn: (id) =>
      leaveFor(async () => {
        const { authorization_url } = await unwrap(
          client.POST("/v1/auth/providers/{id}/invite/start", {
            params: {
              path: { id },
              header: { "X-Requested-With": CSRF_HEADER_VALUE },
            },
            body: { invite_token: token },
          }),
        );
        try {
          // A place an earlier sign-in of this tab meant to return to is not
          // where a new member lands.
          sessionStorage.removeItem(POST_LOGIN_PATH_KEY);
          sessionStorage.setItem(
            INVITE_FLOW_KEY,
            new URL(authorization_url).searchParams.get("state") ?? "",
          );
        } catch {
          // Without it a refused callback speaks of a sign-in, not of joining.
        }
        return authorization_url;
      }),
    onError: (error) => {
      if (inviteGone(error)) onEnded();
    },
  });

  return { start, held };
}

/**
 * One button per login provider that is on. A failed lookup leaves the
 * password steps.
 */
function ProviderSignUp({
  start,
  held,
  lead = false,
}: ReturnType<typeof useProviderStart> & {
  /** They are the way in, not the alternative to the steps above them. */
  readonly lead?: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const methods = useQuery(loginMethodsQuery(client));

  const providers = methods.data?.providers ?? [];
  if (providers.length === 0) return null;
  return (
    <section
      className="flex flex-col gap-3"
      aria-label={t("invite.provider.alternatives")}
    >
      {lead ? null : (
        <>
          <Text variant="sub" className="text-center">
            {t("login.or")}
          </Text>
          <Text variant="sub">{t("invite.provider.hint")}</Text>
        </>
      )}
      {start.error ? (
        <RefusalNote>{t(errorKey(start.error.code))}</RefusalNote>
      ) : null}
      {providers.map((provider) => (
        <Button
          key={provider.id}
          type="button"
          variant="outline"
          disabled={held}
          once={true}
          busy={
            held &&
            start.variables === provider.id &&
            t("login.provider.starting")
          }
          onClick={() => start.mutate(provider.id)}
        >
          {t("invite.provider.submit", { name: provider.display_name })}
        </Button>
      ))}
    </section>
  );
}

const FIELDS = ["display_name", "password"] as const;

function PasswordStep({
  account,
  focus,
  pending,
  send,
  onBack,
}: {
  readonly account: Account;
  readonly focus: boolean;
  readonly pending: boolean;
  readonly send: (values: {
    password: string;
    display_name?: string | undefined;
  }) => Promise<unknown>;
  readonly onBack: () => void;
}) {
  const { t } = useI18n();
  const form = useStepForm(acceptInviteStep, {
    defaultValues: { password: "", display_name: "" },
  });
  const { errors } = form.formState;
  const alerts = formAlerts(errors, FIELDS);

  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      onSubmit={submitStep(form, send, (error) =>
        isApiError(error, "UNAUTHORIZED")
          ? t("invite.wrongPassword")
          : passwordClosed(error)
            ? t("invite.closed.refused")
            : t(errorKey(isApiError(error) ? error.code : "UNKNOWN")),
      )}
    >
      <StepHeading focus={focus}>
        {t(
          account === "existing"
            ? "invite.passwordTitle.existing"
            : "invite.passwordTitle.new",
        )}
      </StepHeading>
      <RefusalNote>{alerts.join(" ")}</RefusalNote>
      {account === "new" ? (
        <Field>
          <FieldLabel>{t("invite.displayName")}</FieldLabel>
          <Input
            type="text"
            autoComplete="name"
            maxLength={DISPLAY_NAME_MAX}
            {...form.register("display_name")}
          />
          <FieldDescription>{t("invite.displayNameHint")}</FieldDescription>
          <FieldError>{errors.display_name?.message}</FieldError>
        </Field>
      ) : null}
      <Field>
        <FieldLabel>{t("invite.password")}</FieldLabel>
        <Input
          type="password"
          autoComplete={
            account === "existing" ? "current-password" : "new-password"
          }
          {...form.register("password")}
        />
        <FieldDescription>
          {t("invite.passwordHint", { min: PASSWORD_MIN_LENGTH })}
        </FieldDescription>
        <FieldError>{errors.password?.message}</FieldError>
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={onBack}>
          {t("invite.back")}
        </Button>
        <Button
          type="submit"
          disabled={pending}
          busy={pending && t("invite.submitting")}
        >
          {t("invite.submit")}
        </Button>
      </div>
    </form>
  );
}
