import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, type components, unwrap } from "@werft-ai/client";
import type { WebSearchDomains } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  RadioGroup,
  RadioGroupItem,
  SettingRow,
  SettingsSection,
  Switch,
  Text,
  Textarea,
} from "@werft-ai/ui";
import { type FormEvent, useId, useState } from "react";
import { meQuery, queryKeys } from "../api/queries.ts";
import {
  permissionReason,
  refusalText,
  useHasPermission,
  useMe,
  useRole,
} from "../auth/guard.tsx";
import { settingsChanged } from "../components/agent-settings-conflict.tsx";
import {
  SavedNow,
  SettingsConflict,
} from "../components/settings-conflict.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import type { OnOutcome } from "./workspace-settings.tsx";

// The contract's bounds; the web takes contracts as types only.
export const WEB_SEARCH_DOMAINS_MAX = 100;
const DOMAIN =
  /^(?=[^/]{1,253}(?:\/|$))[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?:\/[^\s?#*]*)?$/;

type WebSearchRequest = components["schemas"]["WebSearchRequest"];
type Kind = "none" | WebSearchDomains["kind"];

/** The lines typed, each trimmed, its host lowercased; blank lines dropped. */
export function domainsOfText(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => {
      const slash = line.indexOf("/");
      return slash < 0
        ? line.toLowerCase()
        : line.slice(0, slash).toLowerCase() + line.slice(slash);
    });
}

/**
 * What the switch does and does not cover, and, while it is off, that a new
 * workspace starts so and what turning it on opens.
 */
function WebSearchNotes({
  id,
  off,
}: {
  readonly id: string;
  readonly off: boolean;
}) {
  const { t } = useI18n();
  return (
    <div id={id} className="flex flex-col gap-1">
      <Text as="p" variant="meta" className="m-0">
        {t("workspace.webSearchNote")}
      </Text>
      {off ? (
        <Text as="p" variant="meta" className="m-0">
          {t("workspace.webSearchOffNote")}
        </Text>
      ) : null}
    </div>
  );
}

/**
 * WebSearch for the whole workspace, and the one domain list its searches
 * are held to. Owners only; the switch sends the opposite of what the server
 * last said, as the other switches do. Each is saved without the other.
 */
export function WebSearchSetting({
  onOutcome,
}: {
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const me = useMe();
  const role = useRole();
  const workspaceId = me?.workspace?.id ?? "";
  const settings = me?.workspace?.settings;
  const enabled = settings?.web_search ?? false;
  const stored = settings?.web_search_domains ?? null;
  const notesId = useId();
  const reasonId = useId();
  const reason = useHasPermission("workspace.manage")
    ? undefined
    : permissionReason(t, "workspace.manage", role);

  const [conflict, setConflict] = useState(false);

  const save = useMutation<unknown, ApiError, WebSearchRequest>({
    mutationFn: (body) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/web-search", {
          params: { path: { id: workspaceId } },
          body,
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: async (_, body) => {
      onOutcome({
        kind: "notice",
        text: t(
          body.web_search_domains !== undefined
            ? "workspace.webSearchDomainsSaved"
            : body.web_search
              ? "workspace.webSearchSavedOn"
              : "workspace.webSearchSavedOff",
        ),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
    onError: (error) =>
      settingsChanged(error)
        ? setConflict(true)
        : onOutcome({
            kind: "error",
            text: refusalText(t, error, "workspace.manage", role),
          }),
  });

  return (
    <SettingsSection
      title={t("workspace.webSearch")}
      rows={
        <SettingRow
          title={t("workspace.webSearchLabel")}
          meta={
            <div className="flex flex-col gap-1">
              <WebSearchNotes id={notesId} off={!enabled} />
              {reason === undefined ? null : (
                <Text as="div" variant="meta" id={reasonId}>
                  {reason}
                </Text>
              )}
            </div>
          }
          status={
            <Text
              as="div"
              variant="meta"
              aria-hidden="true"
              className="min-w-6 text-right"
            >
              {t(enabled ? "workspace.switchOn" : "workspace.switchOff")}
            </Text>
          }
          control={
            <Switch
              checked={enabled}
              aria-label={t("workspace.webSearchLabel")}
              aria-describedby={`${notesId}${reason === undefined ? "" : ` ${reasonId}`}`}
              aria-disabled={save.isPending || undefined}
              disabled={reason !== undefined || me?.workspace === undefined}
              onCheckedChange={(next) => save.mutate({ web_search: next })}
            />
          }
        />
      }
      foot={
        <DomainList
          stored={stored}
          disabled={reason !== undefined || me?.workspace === undefined}
          pending={save.isPending}
          conflict={conflict}
          onReloaded={() => setConflict(false)}
          onSave={(domains, seen, onSaved) => {
            if (JSON.stringify(domains) === JSON.stringify(seen)) return;
            save.mutate(
              {
                web_search_domains: domains,
                expected_web_search_domains: seen,
              },
              { onSuccess: onSaved },
            );
          }}
        />
      }
    />
  );
}

type DomainEdit = {
  /** The list the edit was begun on. */
  readonly seen: WebSearchDomains | null;
  readonly kind: Kind;
  readonly text: string;
  /** `seen` was read after a refused save, so it is shown beside the edit. */
  readonly readAgain?: boolean;
};

const KIND_LABEL = {
  none: "workspace.webSearchDomainsNone",
  allow: "workspace.webSearchDomainsAllow",
  block: "workspace.webSearchDomainsBlock",
} as const satisfies Record<Kind, MessageKey>;
const KINDS = ["none", "allow", "block"] as const;

function DomainList({
  stored,
  disabled,
  pending,
  conflict,
  onReloaded,
  onSave,
}: {
  readonly stored: WebSearchDomains | null;
  readonly disabled: boolean;
  readonly pending: boolean;
  /** The last save was refused: the list is not the one it was begun on. */
  readonly conflict: boolean;
  readonly onReloaded: () => void;
  readonly onSave: (
    domains: WebSearchDomains | null,
    seen: WebSearchDomains | null,
    onSaved: () => void,
  ) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const id = useId();
  // Null while nothing is changed: the list then shows what is stored.
  const [edit, setEdit] = useState<DomainEdit | null>(null);
  const { seen, kind, text } = edit ?? {
    seen: stored,
    kind: stored?.kind ?? "none",
    text: stored?.domains.join("\n") ?? "",
  };
  const [error, setError] = useState<string | undefined>(undefined);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (conflict) return;
    const onSaved = () => setEdit(null);
    if (kind === "none") {
      setError(undefined);
      onSave(null, seen, onSaved);
      return;
    }
    const domains = domainsOfText(text);
    const bad = domains.find((one) => !DOMAIN.test(one));
    const problem =
      domains.length === 0
        ? t("workspace.webSearchDomainsEmpty")
        : domains.length > WEB_SEARCH_DOMAINS_MAX
          ? t("workspace.webSearchDomainsTooMany", {
              max: WEB_SEARCH_DOMAINS_MAX,
            })
          : bad === undefined
            ? undefined
            : t("workspace.webSearchDomainsInvalid", { domain: bad });
    setError(problem);
    if (problem === undefined)
      onSave({ kind, domains: [...new Set(domains)] }, seen, onSaved);
  };

  return (
    <form className="flex w-full flex-col gap-4" onSubmit={submit} noValidate>
      <Field>
        <p
          className="m-0 font-medium text-control leading-5"
          id={`${id}-title`}
        >
          {t("workspace.webSearchDomains")}
        </p>
        <FieldDescription id={`${id}-hint`}>
          {t("workspace.webSearchDomainsHint")}
        </FieldDescription>
        <RadioGroup
          aria-labelledby={`${id}-title`}
          aria-describedby={`${id}-hint`}
          value={kind}
          disabled={disabled}
          onValueChange={(value) => {
            setEdit({ ...edit, seen, kind: value as Kind, text });
            setError(undefined);
          }}
          className="gap-2"
        >
          {KINDS.map((value) => (
            <Field key={value} orientation="horizontal">
              <RadioGroupItem id={`${id}-${value}`} value={value} />
              <FieldLabel htmlFor={`${id}-${value}`} className="font-normal">
                {t(KIND_LABEL[value])}
              </FieldLabel>
            </Field>
          ))}
        </RadioGroup>
      </Field>
      {kind === "none" ? null : (
        <Field>
          <FieldLabel htmlFor={`${id}-domains`}>
            {t("workspace.webSearchDomainsLabel")}
          </FieldLabel>
          <Textarea
            id={`${id}-domains`}
            name="web_search_domains"
            rows={4}
            className="max-w-105"
            spellCheck={false}
            autoCapitalize="off"
            value={text}
            disabled={disabled}
            aria-invalid={error !== undefined || undefined}
            aria-describedby={`${id}-field-hint${error === undefined ? "" : ` ${id}-error`}`}
            onChange={(event) => {
              setEdit({ ...edit, seen, kind, text: event.target.value });
              setError(undefined);
            }}
          />
          <FieldDescription id={`${id}-field-hint`}>
            {t("workspace.webSearchDomainsFieldHint")}
          </FieldDescription>
          {error === undefined ? null : (
            <FieldError id={`${id}-error`}>{error}</FieldError>
          )}
        </Field>
      )}
      {conflict ? (
        <SettingsConflict
          read={() =>
            queryClient.fetchQuery({ ...meQuery(client), staleTime: 0 })
          }
          refusal={(failure) =>
            refusalText(t, failure, "workspace.manage", role)
          }
          onReloaded={({ workspace }) => {
            const latest = workspace?.settings.web_search_domains ?? null;
            setEdit({ seen: latest, kind, text, readAgain: true });
            onReloaded();
          }}
        />
      ) : edit?.readAgain ? (
        <SavedNow
          value={[
            t(KIND_LABEL[seen?.kind ?? "none"]),
            ...(seen === null ? [] : [seen.domains.join(", ")]),
          ].join(" · ")}
        />
      ) : null}
      <div>
        <Button
          type="submit"
          variant="outline"
          disabled={disabled || conflict}
          aria-disabled={pending || undefined}
        >
          {t("workspace.webSearchDomainsSave")}
        </Button>
      </div>
    </form>
  );
}
