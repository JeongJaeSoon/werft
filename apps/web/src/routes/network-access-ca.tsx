import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type { EgressCa } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Code,
  ConfirmDialog,
  formatTimestamp,
  RowAction,
  RowLines,
  RowList,
  RowListItem,
  SettingsSection,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { useReveal } from "../components/advanced.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { reasonRefusal } from "../components/refusal.ts";
import { useScreenWrite } from "../components/screen-write.ts";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";

const PATH = "/v1/workspace/egress-ca";

type Mode = "staged" | "now";

const REFUSALS = {
  rotation_pending: "networkAccess.ca.error.rotation_pending",
  web_session_required: "networkAccess.ca.error.web_session_required",
} as const satisfies Record<string, MessageKey>;

const STATE = {
  current: "networkAccess.ca.state.current",
  next: "networkAccess.ca.state.next",
  retired: "networkAccess.ca.state.retired",
} as const satisfies Record<EgressCa["state"], MessageKey>;

/** A state from a newer server shows as sent. */
const stateText = (t: Translate, state: string) =>
  Object.hasOwn(STATE, state) ? t(STATE[state as EgressCa["state"]]) : state;

/** Saves the public certificate, for a tool that is handed its trust by hand. */
function save(ca: EgressCa) {
  const url = URL.createObjectURL(
    new Blob([ca.certificate], { type: "application/x-x509-ca-cert" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `werft-egress-ca-${ca.fingerprint.slice(0, 8)}.crt`;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * The installation's certificate authority for inspected HTTPS: which one
 * signs, which waits to take over, and the two ways to rotate. Public
 * certificates only.
 */
export function InspectedHttps() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [asking, setAsking] = useState<Mode | null>(null);
  const status = useQuery({
    queryKey: scopedKey(client, "egress-ca"),
    queryFn: () => unwrap(client.GET(PATH)),
    retry: false,
  });
  const rotate = useScreenWrite(
    (api, variables: { mode: Mode; done: MessageKey }) =>
      unwrap(api.POST(`${PATH}/rotate`, { body: { mode: variables.mode } })),
    {
      refusal: (translate: Translate, error, role) =>
        reasonRefusal(
          translate,
          error,
          REFUSALS,
          "installation.settings.manage",
          role,
        ),
      reread: (api) => [scopedKey(api, "egress-ca")],
      // A refusal is news too: another owner's rotation is already waiting.
      after: "settled",
    },
    {
      onDone: (_answer, variables) => {
        setAsking(null);
        setOutcome({ kind: "notice", text: t(variables.done) });
      },
      onRefused: (text) => {
        setAsking(null);
        setOutcome({ kind: "error", text });
      },
    },
  );
  // A new certificate waits for a person to switch to it, or none was read.
  useReveal(status.isError || Boolean(status.data?.waiting));
  const title = t("networkAccess.ca.title");
  const description = t("networkAccess.ca.description");

  if (status.isPending) {
    return (
      <SettingsSection title={title} description={description} box>
        <Skeleton width="50%" label={t("status.loading.title")} />
      </SettingsSection>
    );
  }
  if (status.isError) {
    return (
      <SettingsSection title={title} description={description} box>
        <LoadFailure
          error={status.error}
          onRetry={() => void status.refetch()}
        />
      </SettingsSection>
    );
  }

  const { items, waiting } = status.data;
  const ask = (mode: Mode) => {
    setOutcome(null);
    setAsking(mode);
  };
  const switchNow = (
    <Button
      type="button"
      variant="outline"
      disabled={rotate.isPending}
      onClick={() => ask("now")}
    >
      {t("networkAccess.ca.now")}
    </Button>
  );

  if (items.length === 0) {
    return (
      <SettingsSection title={title} description={description} box>
        <OutcomeLine outcome={outcome} live />
        <Text variant="sub">{t("networkAccess.ca.empty")}</Text>
        <div>
          <Button
            type="button"
            variant="outline"
            disabled={rotate.isPending}
            once={true}
            onClick={() => {
              setOutcome(null);
              rotate.mutate({
                mode: "staged",
                done: "networkAccess.ca.created",
              });
            }}
            busy={rotate.isPending && t("networkAccess.ca.createPending")}
          >
            {t("networkAccess.ca.create")}
          </Button>
        </div>
      </SettingsSection>
    );
  }

  // With its year: a certificate is made in one and ends in another.
  const day = new Intl.DateTimeFormat(locale, { dateStyle: "long" });
  const staging = !items.some((ca) => ca.state === "next");
  return (
    <SettingsSection
      title={title}
      description={description}
      actions={
        <>
          {staging ? (
            <Button
              type="button"
              variant="outline"
              disabled={rotate.isPending}
              onClick={() => ask("staged")}
            >
              {t("networkAccess.ca.rotate")}
            </Button>
          ) : null}
          {waiting ? null : switchNow}
        </>
      }
    >
      <OutcomeLine outcome={outcome} live />
      {waiting ? (
        <Alert variant="amber" role="note">
          <AlertDescription>{t("networkAccess.ca.waiting")}</AlertDescription>
          <div>{switchNow}</div>
        </Alert>
      ) : null}
      <RowList
        className="[--werft-row-padding-x:var(--werft-space-4)]"
        aria-label={title}
      >
        {items.map((ca) => (
          <RowListItem
            key={ca.id}
            className="max-md:flex-col max-md:items-start max-md:*:data-werft-button:self-end"
          >
            <RowLines>
              <div className="flex flex-wrap items-center gap-2">
                <Badge>{stateText(t, ca.state)}</Badge>
                <Text as="span" variant="meta">
                  {t("networkAccess.ca.fingerprint")}
                </Text>
                <Code className="wrap-anywhere">{ca.fingerprint}</Code>
              </div>
              <Text as="span" variant="meta">
                {t("networkAccess.ca.dates", {
                  created: day.format(new Date(ca.created_at)),
                  expires: day.format(new Date(ca.expires_at)),
                })}
              </Text>
              {ca.trusted_until === null ? null : (
                <Text as="span" variant="meta">
                  {t("networkAccess.ca.trustedUntil", {
                    at: formatTimestamp(ca.trusted_until, locale),
                  })}
                </Text>
              )}
            </RowLines>
            <RowAction
              aria-label={t("networkAccess.ca.downloadFor", {
                state: stateText(t, ca.state),
              })}
              onClick={() => save(ca)}
            >
              {t("networkAccess.ca.download")}
            </RowAction>
          </RowListItem>
        ))}
      </RowList>
      <Text variant="sub">{t("networkAccess.ca.expiry")}</Text>
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => (open ? null : setAsking(null))}
        title={t(
          asking === "now"
            ? "networkAccess.ca.nowTitle"
            : "networkAccess.ca.rotateTitle",
        )}
        consequence={t(
          asking === "now"
            ? "networkAccess.ca.nowBody"
            : "networkAccess.ca.rotateBody",
        )}
        tone={asking === "now" ? "danger" : "default"}
        busy={rotate.isPending}
        confirmLabel={t(
          asking === "now" ? "networkAccess.ca.now" : "networkAccess.ca.rotate",
        )}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          if (asking === null) return;
          rotate.mutate({
            mode: asking,
            done:
              asking === "now"
                ? "networkAccess.ca.switched"
                : "networkAccess.ca.rotated",
          });
        }}
      />
    </SettingsSection>
  );
}
