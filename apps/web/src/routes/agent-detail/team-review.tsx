import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  type ApiClient,
  type components,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import type {
  GetManagingTeamReviewResponse,
  ManagingTeamReview,
  ManagingTeamReviewPart,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Code,
  Field,
  FieldLabel,
  formatTimestamp,
  Input,
  RowAction,
  SettingRow,
  SettingsSection,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { queryKeysOf } from "../../api/queries.ts";
import { useHasPermission } from "../../auth/guard.tsx";
import { hostsText } from "../../components/change-managing-team.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../../components/outcome.tsx";
import { reasonRefusal } from "../../components/refusal.ts";
import { useScreenWrite } from "../../components/screen-write.ts";
import { useI18n } from "../../i18n/i18n.tsx";
import { ENTRY_METHODS } from "../network-access-rules.tsx";
import { secretKeys } from "../secrets-data.ts";
import { FormDialog } from "../settings-entries.tsx";
import type { AgentTab } from "./navigation.ts";

const reviewKey = (client: ApiClient, agentId: string) => [
  ...queryKeysOf(client).agent(agentId),
  "managing-team-review",
];

/** The agent's last change of managing team, for those who may read its settings. */
function useTeamReview(agentId: string) {
  const { client } = useWerft();
  return useQuery({
    queryKey: reviewKey(client, agentId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/managing-team/review", {
          params: { path: { id: agentId } },
        }),
      ) as Promise<GetManagingTeamReviewResponse>,
    retry: false,
  });
}

/** What the last change cut that the agent does not have again. */
export function useTeamCut(
  agentId: string,
): ManagingTeamReview["cut"] | undefined {
  return useTeamReview(agentId).data?.review?.cut;
}

/** Beside what a change of managing team cut from the agent. */
export function CutBadge() {
  const { t } = useI18n();
  return <Badge variant="amber">{t("teamCut.badge")}</Badge>;
}

/**
 * What the new managing team goes through once it has the agent. Opening a
 * part is having gone through it, but for the API keys, which wait until they
 * are revoked or someone keeps them; the section goes once all of them are.
 */
export function TeamReview({
  agentId,
  onOpenTab,
}: {
  readonly agentId: string;
  readonly onOpenTab: (tab: AgentTab) => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const read = useTeamReview(agentId);
  const mark = useScreenWrite(
    (api, body: components["schemas"]["ReviewManagingTeamChangeRequest"]) =>
      unwrap(
        api.POST("/v1/agents/{id}/managing-team/review", {
          params: { path: { id: agentId } },
          body,
        }),
      ),
    {
      refusal: (translate, error, role) =>
        reasonRefusal(translate, error, {}, "agent.managers.manage", role),
      reread: () => [reviewKey(client, agentId)],
      after: "settled",
    },
    {
      onDone: () => setOutcome(null),
      onRefused: (text) => setOutcome({ kind: "error", text }),
    },
  );
  if (read.error && !read.data) {
    // Refused, or an API from before the change was recorded.
    if (
      isApiError(read.error, "FORBIDDEN") ||
      isApiError(read.error, "NOT_FOUND")
    )
      return null;
    return (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );
  }
  const review = read.data?.review;
  if (!review || review.to_review.length === 0) return null;

  const { cut } = review;
  const parts: Record<
    ManagingTeamReviewPart,
    { title: string; hint: string; label: string; open: () => void }
  > = {
    connections: {
      title: t("teamReview.connections", {
        count:
          cut.secrets.length + cut.addresses.length + cut.mcp_servers.length,
      }),
      hint: t("teamReview.connectionsHint"),
      label: t("teamReview.connectionsOpen"),
      open: () =>
        onOpenTab(
          cut.secrets.length > 0
            ? "secrets"
            : cut.mcp_servers.length > 0
              ? "mcp"
              : "network",
        ),
    },
    repositories: {
      title: t("teamReview.repositories", { count: cut.repositories.length }),
      hint: t("teamReview.repositoriesHint"),
      label: t("teamReview.repositoriesOpen"),
      open: () => onOpenTab("github"),
    },
    routines: {
      title: t("teamReview.routines", { count: review.paused_routine_count }),
      hint: t("teamReview.routinesHint"),
      label: t("teamReview.routinesOpen"),
      open: () => onOpenTab("routines"),
    },
    api_keys: {
      title: t("teamReview.keys", { count: review.earlier_api_key_count }),
      hint: t("teamReview.keysHint"),
      label: t("teamReview.keysOpen"),
      open: () => void navigate({ to: "/account", hash: "agent-keys" }),
    },
  };
  const done = [
    review.removed_managers.length > 0
      ? t("teamReview.removed", {
          names: review.removed_managers.join(locale === "ja" ? "、" : ", "),
        })
      : null,
    review.revoked_api_key_count > 0
      ? t("teamReview.revoked", { count: review.revoked_api_key_count })
      : null,
    review.cancelled_request_count > 0
      ? t("teamReview.cancelled", { count: review.cancelled_request_count })
      : null,
  ].filter((line) => line !== null);
  return (
    <SettingsSection
      title={t("teamReview.title", {
        to: review.to.name,
      })}
      description={t("teamReview.intro", {
        at: formatTimestamp(review.changed_at, locale),
        from: review.from.name,
      })}
      rows={review.to_review.map((part) => {
        const { title, hint, label, open } = parts[part];
        return (
          <SettingRow
            key={part}
            title={title}
            description={hint}
            actions={
              part === "api_keys" ? (
                <>
                  <RowAction
                    disabled={mark.isPending}
                    onClick={() =>
                      mark.mutate({
                        part,
                        keep: true,
                        changed_at: review.changed_at,
                      })
                    }
                  >
                    {t("teamReview.keysKeep")}
                  </RowAction>
                  <RowAction onClick={open}>{label}</RowAction>
                </>
              ) : (
                <RowAction
                  onClick={() => {
                    mark.mutate({ part, changed_at: review.changed_at });
                    open();
                  }}
                >
                  {label}
                </RowAction>
              )
            }
          />
        );
      })}
      foot={
        done.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-1 p-0 px-4">
            {done.map((line) => (
              <li key={line}>
                <Text variant="sub">{line}</Text>
              </li>
            ))}
          </ul>
        ) : null
      }
    >
      <OutcomeLine outcome={outcome} live />
    </SettingsSection>
  );
}

type Secret = ManagingTeamReview["cut"]["secrets"][number];

/** The agent's secrets a change of managing team cut, each to connect again. */
export function CutSecrets({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const secrets = useTeamCut(agentId)?.secrets ?? [];
  if (secrets.length === 0 && outcome === null) return null;
  return (
    <SettingsSection
      title={t("teamCut.secrets")}
      description={t("teamCut.secretsIntro")}
      rows={
        secrets.length === 0
          ? null
          : secrets.map((secret) => (
              <SettingRow
                key={secret.id}
                title={<span className="wrap-anywhere">{secret.name}</span>}
                badge={<CutBadge />}
                description={
                  <Code className="wrap-anywhere">
                    {hostsText(secret.hosts)}
                  </Code>
                }
                actions={
                  <Reconnect
                    agentId={agentId}
                    secret={secret}
                    onOutcome={setOutcome}
                  />
                }
              />
            ))
      }
    >
      <OutcomeLine outcome={outcome} live />
    </SettingsSection>
  );
}

type NewConnection = components["schemas"]["CreateApiConnectionRequest"];
type NewField = NewConnection["fields"][number];

const valueName = (fieldNo: number) => `field-${fieldNo}`;

/** The registration as it was, with a value typed again. */
async function register(
  client: ApiClient,
  agentId: string,
  secret: Secret,
  typed: (fieldNo: number) => string,
) {
  const { id } = await unwrap(
    client.POST("/v1/agents/{id}/api-connections", {
      params: { path: { id: agentId } },
      body: {
        name: secret.name,
        hosts: secret.hosts,
        fields: secret.fields.flatMap(
          ({ placement, param_name, ...field }): NewField[] =>
            placement === "bearer" || placement === "basic_password"
              ? [{ ...field, placement }]
              : placement === "header" && param_name !== null
                ? [{ ...field, placement, param_name }]
                : [],
        ),
        // Every method is kept as null, which a new one reads as none named.
        methods: secret.follows_allowed
          ? null
          : ((secret.methods as NewConnection["methods"]) ?? [
              ...ENTRY_METHODS,
            ]),
        path_patterns: secret.path_patterns,
      },
    }),
  );
  const path = { id: agentId, connection_id: id };
  try {
    await unwrap(
      client.PUT("/v1/agents/{id}/api-connections/{connection_id}/key", {
        params: { path },
        body: {
          fields: secret.fields.map(({ field_no }) => ({
            field_no,
            value: typed(field_no),
          })),
        },
      }),
    );
  } catch (error) {
    // One without its value would take the name and read as connected.
    await client
      .DELETE("/v1/agents/{id}/api-connections/{connection_id}", {
        params: { path },
      })
      .catch(() => undefined);
    throw error;
  }
}

function Reconnect({
  agentId,
  secret,
  onOutcome,
}: {
  readonly agentId: string;
  readonly secret: Secret;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const opensHosts = useHasPermission("workspace.manage");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const write = useScreenWrite(
    (client, form: FormData) =>
      register(client, agentId, secret, (fieldNo) =>
        String(form.get(valueName(fieldNo)) ?? ""),
      ),
    {
      refusal: (translate, refused, role) =>
        isApiError(refused, "ALREADY_EXISTS")
          ? translate("teamCut.taken")
          : reasonRefusal(translate, refused, {}, "agent.manage", role),
      reread: (client) => [
        queryKeysOf(client).agent(agentId),
        ...secretKeys(client),
      ],
      after: "done",
      // The value is not to outlive the request that sent it.
      gcTime: 0,
    },
    {
      onDone: () => {
        setOpen(false);
        onOutcome({
          kind: "notice",
          text: t("teamCut.reconnected", { name: secret.name }),
        });
      },
      onRefused: setError,
    },
  );
  const title = t("teamCut.reconnectFor", { name: secret.name });
  return (
    <>
      <RowAction
        aria-label={title}
        onClick={() => {
          onOutcome(null);
          setError(null);
          setOpen(true);
        }}
      >
        {t("teamCut.reconnect")}
      </RowAction>
      <FormDialog
        open={open}
        onOpenChange={(next) => {
          setError(null);
          setOpen(next);
        }}
        pending={write.isPending}
        title={title}
        description={
          <>
            {t("teamCut.reconnectBody", { hosts: hostsText(secret.hosts) })}
            {opensHosts ? null : ` ${t("teamCut.reconnectAsk")}`}
          </>
        }
        error={error}
        submitLabel={t("teamCut.reconnect")}
        pendingLabel={t("teamCut.reconnecting")}
        onSubmit={(form) => {
          setError(null);
          write.mutate(form);
        }}
      >
        {secret.fields.map((field) => (
          <Field key={field.field_no}>
            <FieldLabel>
              <Code size="inherit">{field.env_name}</Code>
            </FieldLabel>
            <Input
              name={valueName(field.field_no)}
              type="password"
              required
              autoComplete="off"
            />
          </Field>
        ))}
      </FormDialog>
    </>
  );
}
