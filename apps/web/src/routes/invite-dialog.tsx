import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type { INVITE_ALREADY_MEMBER, WorkspaceRole } from "@werft-ai/contracts";
import { inviteStep } from "@werft-ai/core/forms";
import {
  formAlerts,
  submitStep,
  useMemberPages,
  useStepForm,
  useWerft,
} from "@werft-ai/react";
import {
  Button,
  buttonVariants,
  ConfirmDialog,
  CopyButton,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DisabledReason,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  formatTimestamp,
  Input,
  NativeSelect,
  NativeSelectOption,
  RefusalNote,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { queryKeysOf } from "../api/queries.ts";
import { roleLabel, useRole, WORKSPACE_ROLE_VALUES } from "../auth/guard.tsx";
import { ReasonButton } from "../auth/reason-button.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { reasonCode } from "../components/refusal.ts";
import { SEARCH_MAX, useSearchTerm } from "../components/search-term.ts";
import { useDialogFunnel } from "../funnel/tanstack-funnel.tsx";
import { useI18n } from "../i18n/i18n.tsx";

// The least authority; anything more is a choice the inviter makes.
const DEFAULT_INVITE_ROLE: WorkspaceRole = "member";

type InviteSteps = {
  details: { expires?: string };
  link: { expires: string };
};

const isObject = (data: unknown): data is InviteSteps["details"] =>
  typeof data === "object" && data !== null;
const hasExpiry = (data: unknown): data is InviteSteps["link"] =>
  isObject(data) && typeof (data as { expires?: unknown }).expires === "string";

/**
 * Opens the invite form: who and with which role. Once the link is made the
 * same dialog shows it in place of the form, with no step indicator: one
 * form and its result are not a flow worth numbering.
 */
export function InviteDialog({
  reason,
  assignableRoles,
  refusal,
}: {
  /** From the member list; the invite accepts these and no other. */
  readonly assignableRoles: readonly WorkspaceRole[];
  readonly reason: string | undefined;
  /** Words a refused request the way the page words a disabled action. */
  readonly refusal: (error: ApiError, role: string | undefined) => string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  // A link on screen that was never copied: leaving loses it for good.
  const [uncopied, setUncopied] = useState(false);
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const confirmLeave = (leave: () => void) => {
    if (uncopied) setLeaving(() => leave);
    else leave();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else confirmLeave(() => setOpen(false));
      }}
    >
      {/* As the trigger, the button gets the focus back when the dialog closes. */}
      <DialogTrigger asChild>
        <ReasonButton
          type="button"
          className={buttonVariants()}
          reason={reason}
        >
          <Plus aria-hidden="true" />
          {t("members.invite.open")}
        </ReasonButton>
      </DialogTrigger>
      <DialogContent>
        <InviteFlow
          assignableRoles={assignableRoles}
          refusal={refusal}
          onUncopied={setUncopied}
          confirmLeave={confirmLeave}
        />
        {/* Inside the content, so Radix stacks it over the invite dialog:
            Escape and outside clicks close this one alone. */}
        <ConfirmDialog
          open={leaving !== null}
          onOpenChange={(next) => {
            if (!next) setLeaving(null);
          }}
          title={t("members.invite.leave.title")}
          consequence={t("members.invite.leave.consequence")}
          confirmLabel={t("members.invite.leave.confirm")}
          cancelLabel={t("members.invite.leave.cancel")}
          tone="danger"
          onConfirm={() => {
            leaving?.();
            setLeaving(null);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

/*
 * Mounted while the dialog is open, so each opening starts on the first
 * step. The link holds a token that works once: it stays in this component
 * and never goes into the flow's stored input, where history would keep it.
 */
function InviteFlow({
  assignableRoles,
  refusal,
  onUncopied,
  confirmLeave,
}: {
  readonly assignableRoles: readonly WorkspaceRole[];
  readonly onUncopied: (uncopied: boolean) => void;
  /** Runs `leave` now, or once the inviter agrees to lose the link. */
  readonly confirmLeave: (leave: () => void) => void;
  readonly refusal: (error: ApiError, role: string | undefined) => string;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const [url, setUrl] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // Every link the clipboard took, so copies that finish out of order after
  // browser Back still count for their own link only.
  const [copiedUrls, setCopiedUrls] = useState<ReadonlySet<string>>(new Set());
  const linkRef = useRef<HTMLInputElement>(null);
  // A request still out when the dialog closes must not move the next opening.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const funnel = useDialogFunnel<InviteSteps>({
    id: "invite",
    initial: { step: "details", context: {} },
    steps: {
      details: { guard: isObject },
      link: { guard: hasExpiry },
    },
  });
  const showingLink = funnel.step === "link" && url !== null;
  // Only the link step asks: after browser Back the link is already off screen.
  const uncopied = showingLink && !copiedUrls.has(url);
  useEffect(() => {
    onUncopied(uncopied);
    return () => onUncopied(false);
  }, [uncopied, onUncopied]);

  const invite = useMutation<
    { accept_path: string; expires_at: string },
    ApiError,
    { email: string; role: WorkspaceRole }
  >({
    mutationFn: (body) => unwrap(client.POST("/v1/invites", { body })),
    // The response carries the token; keep it nowhere but the screen.
    gcTime: 0,
    onSuccess: async (created) => {
      if (mounted.current) {
        // A new link after browser Back: the last one's copy notice is not about it.
        setOutcome(null);
        setUrl(`${window.location.origin}${created.accept_path}`);
        await funnel.history.push("link", { expires: created.expires_at });
      }
      await queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).invites,
      });
    },
  });

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {showingLink
            ? t("members.invite.created")
            : t("members.invite.title")}
        </DialogTitle>
        <DialogDescription>
          {showingLink
            ? t("members.invite.createdDescription")
            : t("members.invite.description")}
        </DialogDescription>
      </DialogHeader>
      <funnel.Render
        details={() => (
          <DetailsStep
            assignableRoles={assignableRoles}
            pending={invite.isPending}
            send={(values) => invite.mutateAsync(values)}
            serverMessage={(error) => refusal(error as ApiError, role)}
          />
        )}
        link={({ context, history }) =>
          url === null ? (
            // Forward into a link step from an earlier opening: its link
            // was never kept, so the flow starts over.
            <StartOver onStart={() => void history.replace("details", {})} />
          ) : (
            <div className="flex flex-col gap-4" data-testid="invite-link">
              <Field>
                <FieldLabel>{t("members.invite.link")}</FieldLabel>
                <LinkFocus target={linkRef} />
                <Input
                  ref={linkRef}
                  className="font-mono"
                  type="text"
                  readOnly
                  value={url}
                  onFocus={(event) => event.target.select()}
                />
                <FieldDescription>
                  {t("members.invite.linkOnce", {
                    expires: formatTimestamp(context.expires, locale),
                  })}
                </FieldDescription>
              </Field>
              <OutcomeLine outcome={outcome} />
              <DialogFooter>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    confirmLeave(() => {
                      setUrl(null);
                      setOutcome(null);
                      // Detach the observer so gcTime 0 drops the response too.
                      invite.reset();
                      void history.replace("details", {});
                    })
                  }
                >
                  {t("members.invite.again")}
                </Button>
                <CopyButton
                  value={url}
                  variant="outline"
                  label={t("members.invite.copy")}
                  icon="none"
                  fallbackField={linkRef}
                  onResult={(worked, copiedUrl) => {
                    if (worked)
                      setCopiedUrls((copied) => new Set(copied).add(copiedUrl));
                    setOutcome(
                      worked
                        ? { kind: "notice", text: t("members.invite.copied") }
                        : {
                            kind: "error",
                            text: t("members.invite.copyFailed"),
                          },
                    );
                  }}
                />
                <DialogClose asChild>
                  <Button type="button">{t("members.invite.close")}</Button>
                </DialogClose>
              </DialogFooter>
            </div>
          )
        }
      />
    </>
  );
}

function StartOver({ onStart }: { readonly onStart: () => void }) {
  // Once, when the empty step shows.
  useEffect(onStart, []);
  return null;
}

/** Puts the focus on the new link, which selects it ready to copy. */
function LinkFocus({
  target,
}: {
  readonly target: RefObject<HTMLInputElement | null>;
}) {
  useEffect(() => target.current?.focus(), [target]);
  return null;
}

const FIELDS = ["email", "role"] as const;

const ALREADY_MEMBER: typeof INVITE_ALREADY_MEMBER = "already_member";

/** The refusal of an address that stays with another person's account. */
const ADDRESS_STAYS = "address_stays";

const isAlreadyMember = (error: unknown) =>
  isApiError(error, "ALREADY_EXISTS") && reasonCode(error) === ALREADY_MEMBER;

function DetailsStep({
  assignableRoles: grantable,
  pending,
  send,
  serverMessage,
}: {
  readonly assignableRoles: readonly WorkspaceRole[];
  readonly pending: boolean;
  readonly send: (values: {
    email: string;
    role: WorkspaceRole;
  }) => Promise<unknown>;
  readonly serverMessage: (error: unknown) => string;
}) {
  const { t } = useI18n();
  const form = useStepForm(inviteStep, {
    defaultValues: { email: "", role: DEFAULT_INVITE_ROLE },
  });
  const { errors } = form.formState;
  const stays = errors.email?.type === ADDRESS_STAYS;
  const email = form.watch("email");
  // On opening Radix does this; back from the link step the button that was
  // focused is gone and the keyboard would land on <body>.
  const { setFocus } = form;
  useEffect(() => setFocus("email"), [setFocus]);
  // The server's refusal of a member's address belongs to the email field,
  // unless the field moved on to another address while the request ran.
  const sendOrMark = async (values: { email: string; role: WorkspaceRole }) => {
    try {
      await send(values);
    } catch (error) {
      const stays = isApiError(error) && reasonCode(error) === ADDRESS_STAYS;
      if (!stays && !isAlreadyMember(error)) throw error;
      const sent = values.email.trim().toLowerCase();
      if (form.getValues("email").trim().toLowerCase() !== sent) return;
      form.setError("email", {
        type: stays ? ADDRESS_STAYS : "server",
        message: stays
          ? serverMessage(error)
          : t("members.invite.alreadyMember"),
      });
    }
  };

  // Re-inviting someone whose membership is off leads nowhere when their
  // account has no password (Google sign-in only): the invite asks for one.
  // Enabling the membership is the way back for everyone. The server
  // searches for the typed address once typing pauses, instead of the
  // dialog reading every member; it matches what contains the term, so the
  // longest term it takes still finds a longer address.
  const typed = useSearchTerm(email);
  const searched = typed?.includes("@")
    ? typed.slice(0, SEARCH_MAX)
    : undefined;
  const matches = useMemberPages(searched, { enabled: searched !== undefined });
  const address = email.trim().toLowerCase();
  const sameAddress = matches.data?.pages
    .flatMap((page) => page.items)
    .find((member) => member.email.toLowerCase() === address);
  const disabledMatch =
    sameAddress && sameAddress.disabled_at !== null ? sameAddress : undefined;
  // Other addresses containing this one may fill the first pages. A page
  // that failed stops the search: the hint is advice, not a check.
  const { hasNextPage, isFetching, isError, fetchNextPage } = matches;
  const keepLooking =
    searched !== undefined &&
    !sameAddress &&
    hasNextPage &&
    !isFetching &&
    !isError;
  useEffect(() => {
    if (keepLooking) void fetchNextPage();
  }, [keepLooking, fetchNextPage]);

  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      onSubmit={submitStep(form, sendOrMark, serverMessage)}
    >
      <RefusalNote>{formAlerts(errors, FIELDS).join(" ")}</RefusalNote>
      <Field>
        <FieldLabel>{t("members.invite.email")}</FieldLabel>
        <Input type="email" autoComplete="off" {...form.register("email")} />
        {disabledMatch && !stays ? (
          <FieldDescription>
            {t("members.invite.disabledHint", {
              name: disabledMatch.display_name,
            })}
          </FieldDescription>
        ) : null}
        {/* Two ways on to read, which a note over the next field would hide. */}
        <FieldError inPlace={stays}>{errors.email?.message}</FieldError>
      </Field>
      <Field>
        <FieldLabel>{t("members.invite.role")}</FieldLabel>
        <NativeSelect {...form.register("role")}>
          {WORKSPACE_ROLE_VALUES.map((value) => (
            <NativeSelectOption
              key={value}
              value={value}
              disabled={!grantable.includes(value)}
            >
              {roleLabel(t, value)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <FieldError>{errors.role?.message}</FieldError>
      </Field>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t("common.cancel")}
          </Button>
        </DialogClose>
        <DisabledReason
          mode="control"
          reason={
            !email.trim() || !grantable.includes(form.watch("role"))
              ? t("common.fillFirst")
              : sameAddress && !disabledMatch
                ? t("members.invite.alreadyMember")
                : undefined
          }
        >
          <Button
            type="submit"
            busy={pending && t("members.invite.submitting")}
          >
            {t("members.invite.submit")}
          </Button>
        </DisabledReason>
      </DialogFooter>
    </form>
  );
}
