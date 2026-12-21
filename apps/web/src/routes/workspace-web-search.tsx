import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { WebSearchDomains, WebSearchRequest } from "@werft-ai/contracts";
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
import { queryKeys } from "../api/queries.ts";
import {
  permissionReason,
  refusalText,
  useHasPermission,
  useMe,
  useRole,
} from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import type { OnOutcome } from "./workspace-settings.tsx";

// The contract's bounds; the web takes contracts as types only.
export const WEB_SEARCH_DOMAINS_MAX = 100;
const DOMAIN =
  /^(?=[^/]{1,253}(?:\/|$))[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?:\/[^\s?#*]*)?$/;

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

const NOTES = [
  "workspace.webSearchQuery",
  "workspace.webSearchPages",
  "workspace.webSearchSeparate",
] as const;

/**
 * WebSearch for the whole workspace, and the one domain list its searches
 * are held to. Admins only; the switch sends the opposite of what the server
 * last said, as the other switches do, with the list as it is stored.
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
  const hintId = useId();
  const notesId = useId();
  const reasonId = useId();
  const reason = useHasPermission("workspace.manage")
    ? undefined
    : permissionReason(t, "workspace.manage", role);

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
          body.web_search_domains !== stored
            ? "workspace.webSearchDomainsSaved"
            : body.web_search
              ? "workspace.webSearchSavedOn"
              : "workspace.webSearchSavedOff",
        ),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
    onError: (error) =>
      onOutcome({
        kind: "error",
        text: refusalText(t, error, "workspace.manage", role),
      }),
  });

  return (
    <SettingsSection
      title={t("workspace.webSearch")}
      description={t("workspace.webSearchHint")}
      descriptionId={hintId}
      rows={
        <SettingRow
          title={t("workspace.webSearchLabel")}
          meta={
            <div className="flex flex-col gap-1">
              <ul
                id={notesId}
                className="m-0 flex list-none flex-col gap-1 p-0"
              >
                {NOTES.map((note) => (
                  <li key={note}>
                    <Text as="span" variant="meta">
                      {t(note)}
                    </Text>
                  </li>
                ))}
              </ul>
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
              {t(enabled ? "workspace.guestOn" : "workspace.guestOff")}
            </Text>
          }
          control={
            <Switch
              checked={enabled}
              aria-label={t("workspace.webSearchLabel")}
              aria-describedby={`${hintId} ${notesId}${reason === undefined ? "" : ` ${reasonId}`}`}
              aria-disabled={save.isPending || undefined}
              disabled={reason !== undefined || me?.workspace === undefined}
              onCheckedChange={(next) =>
                save.mutate({
                  web_search: next,
                  web_search_domains: stored,
                })
              }
            />
          }
        />
      }
      foot={
        <DomainList
          key={JSON.stringify(stored)}
          stored={stored}
          disabled={reason !== undefined || me?.workspace === undefined}
          pending={save.isPending}
          onSave={(domains) =>
            save.mutate({ web_search: enabled, web_search_domains: domains })
          }
        />
      }
    />
  );
}

function DomainList({
  stored,
  disabled,
  pending,
  onSave,
}: {
  readonly stored: WebSearchDomains | null;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onSave: (domains: WebSearchDomains | null) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [kind, setKind] = useState<Kind>(stored?.kind ?? "none");
  const [text, setText] = useState(stored?.domains.join("\n") ?? "");
  const [error, setError] = useState<string | undefined>(undefined);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (kind === "none") {
      setError(undefined);
      onSave(null);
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
    if (problem === undefined) onSave({ kind, domains: [...new Set(domains)] });
  };

  const kinds = [
    ["none", "workspace.webSearchDomainsNone"],
    ["allow", "workspace.webSearchDomainsAllow"],
    ["block", "workspace.webSearchDomainsBlock"],
  ] as const;

  return (
    <form className="flex w-full flex-col gap-4" onSubmit={submit} noValidate>
      <Field>
        <p className="m-0 font-medium text-sm leading-snug" id={`${id}-title`}>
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
            setKind(value as Kind);
            setError(undefined);
          }}
          className="gap-2"
        >
          {kinds.map(([value, label]) => (
            <Field key={value} orientation="horizontal">
              <RadioGroupItem id={`${id}-${value}`} value={value} />
              <FieldLabel htmlFor={`${id}-${value}`} className="font-normal">
                {t(label)}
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
              setText(event.target.value);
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
      <div>
        <Button
          type="submit"
          variant="outline"
          disabled={disabled}
          aria-disabled={pending || undefined}
        >
          {t("workspace.webSearchDomainsSave")}
        </Button>
      </div>
    </form>
  );
}

/** The settings as they stand, for someone who may change none of them. */
export function WebSearchValue() {
  const { t } = useI18n();
  const settings = useMe()?.workspace?.settings;
  const domains = settings?.web_search_domains ?? null;
  return (
    <SettingsSection
      title={t("workspace.webSearch")}
      description={t("workspace.webSearchHint")}
      box
    >
      <div>
        {t(
          settings?.web_search
            ? "workspace.webSearchValueOn"
            : "workspace.webSearchValueOff",
        )}
      </div>
      {domains === null ? null : (
        <div>
          {t(
            domains.kind === "allow"
              ? "workspace.webSearchDomainsValueAllow"
              : "workspace.webSearchDomainsValueBlock",
            { domains: domains.domains.join(", ") },
          )}
        </div>
      )}
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {NOTES.map((note) => (
          <li key={note}>
            <Text as="span" variant="meta">
              {t(note)}
            </Text>
          </li>
        ))}
      </ul>
    </SettingsSection>
  );
}
