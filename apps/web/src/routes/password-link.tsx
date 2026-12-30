import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  buttonVariants,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  RefusalNote,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { type FormEvent, useEffect } from "react";
import { loginMethodsQuery } from "../api/queries.ts";
import { PASSWORD_MIN_LENGTH } from "../auth/limits.ts";
import { AuthActions, AuthPage } from "../components/auth-page.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";

/** Where a one-time link opens: the person sets a new password for themselves. */
export function PasswordLinkScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  // The token lives in the fragment, which no request carries.
  const token = useLocation({
    select: ({ hash }) =>
      new URLSearchParams(hash.replace(/^#/, "")).get("reset") ?? "",
  });
  const check = useMutation<{ readonly primary_owner: boolean }, ApiError>({
    meta: { public: true },
    mutationFn: () =>
      unwrap(client.POST("/v1/auth/password-reset/check", { body: { token } })),
  });
  const { mutate } = check;
  useEffect(() => {
    if (token) mutate();
  }, [token, mutate]);

  // The link is the only input: a malformed one (400) is as unusable as a spent one.
  if (!token || check.error?.status === 401 || check.error?.status === 400)
    return <LinkUnusable />;
  if (check.isSuccess)
    return (
      <PasswordForm primaryOwner={check.data.primary_owner} token={token} />
    );
  return (
    <AuthPage title={t("passwordLink.title")}>
      {check.error ? (
        <StatusScreen
          kind="error"
          detail={errorKey(check.error.code)}
          onRetry={() => mutate()}
        />
      ) : (
        <StatusScreen kind="loading" />
      )}
    </AuthPage>
  );
}

function LinkUnusable() {
  const { t } = useI18n();
  return (
    <AuthPage
      status="password-link-unusable"
      alert
      title={t("passwordLink.unusable.title")}
      description={t("passwordLink.unusable.body")}
    >
      <AuthActions>
        <Link className={buttonVariants()} to="/login">
          {t("login.provider.backToLogin")}
        </Link>
      </AuthActions>
    </AuthPage>
  );
}

function PasswordForm({
  token,
  primaryOwner,
}: {
  readonly primaryOwner: boolean;
  readonly token: string;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const closed =
    useQuery(loginMethodsQuery(client)).data?.password === "emergency_only";
  const create = useMutation<unknown, ApiError, string>({
    meta: { public: true },
    // The variables hold the password; keep it nowhere once the attempt ends.
    gcTime: 0,
    mutationFn: (password) =>
      unwrap(
        client.POST("/v1/auth/password-reset", { body: { token, password } }),
      ),
    onSuccess: async () => {
      // Every session of theirs ended with it, this browser's too.
      queryClient.clear();
      await navigate({
        to: "/login",
        search: { notice: "password_created" },
        replace: true,
      });
    },
  });
  // It died meanwhile (401), or is no longer its issuer's to give (403).
  if (create.error?.status === 401 || create.error?.status === 403)
    return <LinkUnusable />;
  return (
    <AuthPage
      title={t("passwordLink.title")}
      description={
        <>
          {t("passwordLink.intro")}
          {closed ? (
            <span className="mt-2 block">
              {t("passwordLink.closed")}
              {primaryOwner ? ` ${t("passwordLink.closed.emergency")}` : null}
            </span>
          ) : null}
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          create.mutate(String(form.get("new_password")));
        }}
      >
        <Field>
          <FieldLabel>{t("loginMethods.create.label")}</FieldLabel>
          <Input
            name="new_password"
            type="password"
            autoComplete="new-password"
            minLength={PASSWORD_MIN_LENGTH}
            required
          />
          <FieldDescription>
            {t("bootstrap.passwordHint", { min: PASSWORD_MIN_LENGTH })}
          </FieldDescription>
        </Field>
        {create.error ? (
          <RefusalNote>{t(errorKey(create.error.code))}</RefusalNote>
        ) : null}
        <Button
          type="submit"
          disabled={create.isPending}
          busy={create.isPending && t("bootstrap.submitting")}
        >
          {t("passwordLink.submit")}
        </Button>
      </form>
      <Text variant="sub">
        <TextLink asChild underline="always">
          <Link to="/login">{t("login.provider.backToLogin")}</Link>
        </TextLink>
      </Text>
    </AuthPage>
  );
}
