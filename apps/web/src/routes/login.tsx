import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { type ApiError, CSRF_HEADER_VALUE, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { Button, Field, FieldLabel, Input, Text } from "@werft-ai/ui";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { loginMethodsQuery } from "../api/queries.ts";
import { AuthPage, FormError, Notice } from "../components/auth-page.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The email bootstrap just created, to fill in on the login form. */
    readonly loginEmail?: string;
  }
}

const NOTICES = ["bootstrap_done", "logged_out", "created"] as const;
type NoticeKind = (typeof NOTICES)[number];

export interface LoginSearch {
  /** Where to go after logging in; a same-origin path only. */
  readonly redirect?: string;
  readonly notice?: NoticeKind;
}

/**
 * Only a path on this origin survives: `//evil.example` and `https://…`
 * would turn the login page into an open redirect.
 */
export function safeRedirect(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (!value.startsWith("/") || value.startsWith("//")) return undefined;
  if (value.includes("\\")) return undefined;
  return value;
}

/** Where a sign-in lands when it was not sent from somewhere: everyone's inbox. */
export const SIGNED_IN_PATH = "/inbox";

/**
 * Where a sign-in lands. The bare console address is no page someone was
 * on (the sign-in guard records it for a fresh visit too), so it lands on
 * the inbox like a sign-in sent from nowhere.
 */
export function signedInPath(redirect: unknown): string {
  const path = safeRedirect(redirect);
  return path && path !== "/" ? path : SIGNED_IN_PATH;
}

/** On this form a 401 or 429 is about the password just typed. */
function passwordRefusal(code: string): MessageKey {
  if (code === "UNAUTHORIZED") return "login.wrongCredentials";
  if (code === "RATE_LIMITED") return "login.tooManyAttempts";
  return errorKey(code);
}

/** Where the Google round trip returns to after the callback; per tab. */
export const POST_LOGIN_PATH_KEY = "ap.postLoginPath";

export function loginSearch(search: Record<string, unknown>): LoginSearch {
  const redirect = safeRedirect(search.redirect);
  const notice = NOTICES.find((value) => value === search.notice);
  return {
    ...(redirect ? { redirect } : {}),
    ...(notice ? { notice } : {}),
  };
}

const NOTICE_KEY = {
  bootstrap_done: "login.notice.bootstrapDone",
  logged_out: "login.notice.loggedOut",
  created: "login.notice.created",
} as const;

export function LoginScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const search = useSearch({ from: "/login" });
  // The root route passes the raw query through, so a value loginSearch
  // dropped can still be here.
  const redirect = safeRedirect(search.redirect);
  const loginEmail = useLocation({ select: (l) => l.state.loginEmail });
  const [email, setEmail] = useState(loginEmail ?? "");
  const [password, setPassword] = useState("");
  const methods = useQuery(loginMethodsQuery(client));
  const [emergency, setEmergency] = useState(false);
  const emailField = useRef<HTMLInputElement>(null);
  // Passwords closed to everyone but the emergency admin: the form waits
  // behind a button. A form someone is already filling in stays, since the
  // answer can arrive after they started; so does it when the answer fails.
  // Having started is remembered apart from the values: clearing a field
  // to retype it is not leaving the form.
  const [started, setStarted] = useState(email !== "");
  const closed = methods.data?.password === "emergency_only";
  const formShown = !closed || emergency || started;
  useEffect(() => {
    // The button that opened the form is gone; the keyboard goes on to it.
    if (emergency) emailField.current?.focus();
  }, [emergency]);

  const login = useMutation<unknown, ApiError>({
    meta: { public: true },
    mutationFn: () =>
      unwrap(
        client.POST("/v1/auth/login", {
          // The operation declares the header, so its types require it here
          // although the client middleware sets the same value.
          params: { header: { "X-Requested-With": CSRF_HEADER_VALUE } },
          body: { email, password },
        }),
      ),
    onSuccess: async () => {
      queryClient.clear();
      await navigate({ to: signedInPath(redirect) });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    login.mutate();
  };

  return (
    <AuthPage title={t("login.title")}>
      {redirect ? <StatusScreen kind="login-required" action={false} /> : null}
      {/* A failed attempt makes "the owner is ready" old news. */}
      {search.notice && !login.error ? (
        <Notice>{t(NOTICE_KEY[search.notice])}</Notice>
      ) : null}
      {closed ? <ProviderChoices redirect={redirect} lead /> : null}
      {formShown ? null : (
        <Button
          type="button"
          variant="ghost"
          onClick={() => setEmergency(true)}
        >
          {t("login.emergency.open")}
        </Button>
      )}
      <form
        className="flex flex-col gap-4"
        onSubmit={submit}
        hidden={!formShown}
      >
        {closed ? <Text variant="sub">{t("login.emergency.hint")}</Text> : null}
        <Field>
          <FieldLabel>{t("login.email")}</FieldLabel>
          <Input
            ref={emailField}
            type="email"
            name="email"
            autoComplete="username"
            required
            value={email}
            onChange={(event) => {
              setStarted(true);
              setEmail(event.target.value);
            }}
          />
        </Field>
        <Field>
          <FieldLabel>{t("login.password")}</FieldLabel>
          <Input
            type="password"
            name="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => {
              setStarted(true);
              setPassword(event.target.value);
            }}
          />
        </Field>
        {login.error ? (
          <FormError>{t(passwordRefusal(login.error.code))}</FormError>
        ) : null}
        <Button type="submit" disabled={login.isPending}>
          {login.isPending ? t("login.submitting") : t("login.submit")}
        </Button>
      </form>
      {closed ? null : <ProviderChoices redirect={redirect} />}
    </AuthPage>
  );
}

/**
 * The other ways in: one button per login provider the server says is turned
 * on. A failed lookup leaves the password form.
 */
function ProviderChoices({
  redirect,
  lead = false,
}: {
  readonly redirect: string | undefined;
  /** They are the way in, not the alternative to the form above them. */
  readonly lead?: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const [held, leaveFor] = useLeave();
  const methods = useQuery(loginMethodsQuery(client));

  const start = useMutation<void, ApiError, string>({
    meta: { public: true },
    mutationFn: (id) =>
      leaveFor(async () => {
        const { authorization_url } = await unwrap(
          client.POST("/v1/auth/providers/{id}/start", {
            params: {
              path: { id },
              header: { "X-Requested-With": CSRF_HEADER_VALUE },
            },
          }),
        );
        try {
          if (redirect) sessionStorage.setItem(POST_LOGIN_PATH_KEY, redirect);
          else sessionStorage.removeItem(POST_LOGIN_PATH_KEY);
        } catch {
          // Without storage the callback lands on the inbox; the sign-in still works.
        }
        return authorization_url;
      }),
  });

  const providers = methods.data?.providers ?? [];
  if (providers.length === 0) return null;
  return (
    <section
      className="flex flex-col gap-3"
      aria-label={t(lead ? "login.provider.title" : "login.alternatives")}
    >
      {lead ? null : (
        <Text variant="sub" className="text-center">
          {t("login.or")}
        </Text>
      )}
      {start.error ? (
        <FormError>{t(errorKey(start.error.code))}</FormError>
      ) : null}
      {providers.map((provider) => (
        <Button
          key={provider.id}
          type="button"
          variant="outline"
          // A provider's name can be one 64-letter word: it wraps anywhere
          // and the button grows to hold it.
          className="h-auto min-h-[var(--werft-control-height)] min-w-0 shrink whitespace-normal py-1.5 text-center [overflow-wrap:anywhere]"
          disabled={held}
          onClick={() => start.mutate(provider.id)}
        >
          {held && start.variables === provider.id
            ? t("login.provider.starting")
            : t("login.provider.submit", { name: provider.display_name })}
        </Button>
      ))}
    </section>
  );
}
