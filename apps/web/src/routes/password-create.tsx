import { useMutation } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { Field, FieldDescription, FieldLabel, Input } from "@werft-ai/ui";
import { PASSWORD_MIN_LENGTH } from "../auth/limits.ts";
import { reasonKey } from "../components/refusal.ts";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";
import type { ReauthReason } from "./owner-transfer.ts";
import { FormDialog } from "./settings-entries.tsx";

/** The screen a person makes their password from, and comes back to. */
type Place = "account" | "login-settings";

/** The place and the `state` this tab left for the provider with. */
const FLOW_KEY = "ap.passwordCreate";

/** Where the flow that came back with `state` was started; null for another. */
export function passwordFlowPlace(state: string | undefined): Place | null {
  try {
    const [place, started] = sessionStorage.getItem(FLOW_KEY)?.split(" ") ?? [];
    return started && started === state ? (place as Place) : null;
  } catch {
    return null;
  }
}

export function forgetPasswordFlow(): void {
  sessionStorage.removeItem(FLOW_KEY);
}

/** What making one came to, carried by the provider callback. */
interface PasswordCreated {
  /** Absent for one that was made. */
  readonly refused?: MessageKey;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    readonly passwordCreated?: PasswordCreated;
  }
}

/** Reads what this screen was brought, and takes it off the history entry. */
export function usePasswordCreated() {
  const navigate = useNavigate();
  const came = useLocation({
    select: (location) => location.state.passwordCreated,
  });
  return {
    came,
    forget: () => {
      if (came)
        void navigate({
          to: ".",
          replace: true,
          resetScroll: false,
          state: ({ passwordCreated: _, ...rest }) => rest,
        });
    },
  };
}

const REASONS: Readonly<Record<ReauthReason | "has_password", MessageKey>> = {
  login_time_missing: "loginMethods.create.stale",
  login_time_stale: "loginMethods.create.stale",
  other_account: "loginMethods.create.otherAccount",
  domain_not_allowed: "loginMethods.create.domain",
  method_unconfirmed: "loginMethods.reason.unconfirmed",
  password_required: "loginMethods.create.exists",
  has_password: "loginMethods.create.exists",
};

/** Why none was made; `back`: said by the callback, not by the start. */
export function createRefusalKey(error: ApiError, back = false): MessageKey {
  if (error.code === "NOT_FOUND") return "loginMethods.error.providerOff";
  return (
    reasonKey(error, REASONS) ??
    (back ? "loginMethods.create.failed" : errorKey(error.code))
  );
}

/**
 * Makes the password of a person who has none. They sign in again at their
 * provider first, and it is made as they come back.
 */
export function CreatePasswordDialog({
  open,
  onClose,
  opener,
  place,
  title,
  description,
  refused,
  onRefused,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly opener?: HTMLElement | null;
  readonly place: Place;
  readonly title: string;
  readonly description: string;
  /** What the last try came to, brought back by the callback. */
  readonly refused: MessageKey | undefined;
  /** A refusal is often news: the caller reads again. */
  readonly onRefused: () => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const [held, leaveFor] = useLeave();
  const start = useMutation<void, ApiError, string>({
    // The variables hold the password; keep it nowhere once the attempt ends.
    gcTime: 0,
    mutationFn: (new_password) =>
      leaveFor(async () => {
        const { authorization_url } = await unwrap(
          client.POST("/v1/auth/me/reauth/start", {
            body: { action: { kind: "create_password" }, new_password },
          }),
        );
        try {
          const state = new URL(authorization_url).searchParams.get("state");
          sessionStorage.setItem(FLOW_KEY, `${place} ${state ?? ""}`);
        } catch {
          // Without it a refused callback leads back to the login page.
        }
        return authorization_url;
      }),
    onError: onRefused,
  });
  const error = start.error ? createRefusalKey(start.error) : refused;
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        start.reset();
        onClose();
      }}
      {...(opener === undefined ? {} : { opener })}
      pending={held || start.isPending}
      title={title}
      description={description}
      error={error ? t(error) : null}
      submitLabel={t("loginMethods.create.submit")}
      pendingLabel={t("loginMethods.starting")}
      onSubmit={(form) => start.mutate(String(form.get("new_password")))}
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
    </FormDialog>
  );
}
