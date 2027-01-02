import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  AgentBuiltinTools,
  BuiltinToolGroup,
  BuiltinToolPermissions,
  ToolPermission,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  PHONE_QUERY,
  RefusalNote,
  SettingRow,
  SettingsSection,
  useMediaQuery,
} from "@werft-ai/ui";
import { TriangleAlert } from "lucide-react";
import { useId } from "react";
import { scopedKey } from "../../api/queries.ts";
import { useRole } from "../../auth/guard.tsx";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import { useAllowRules } from "../../components/allow-rules-data.ts";
import { LoadFailure } from "../../components/load-failure.tsx";
import { StatusScreen } from "../../components/status-screen.tsx";
import {
  PERMISSION_NAMES,
  PERMISSIONS,
  useUndoNotice,
} from "../../components/tool-permissions.tsx";
import { type Translate, useI18n } from "../../i18n/i18n.tsx";

const SHELL = {
  name: "builtinTools.shell",
  allow: "builtinTools.shell.allow",
  ask: "builtinTools.shell.ask",
  block: "builtinTools.shell.block",
} as const;
/** The groups whose work the shell can do too, and what it then still does. */
const BESIDE_SHELL = {
  file_edit: {
    name: "builtinTools.file_edit",
    allow: "builtinTools.file_edit.allow",
    ask: "builtinTools.file_edit.ask",
    block: "builtinTools.file_edit.block",
    blockTool: "builtinTools.file_edit.blockTool",
    askShell: "builtinTools.file_edit.askShell",
    blockShell: "builtinTools.file_edit.blockShell",
    blockShellAsk: "builtinTools.file_edit.blockShellAsk",
  },
  web: {
    name: "builtinTools.web",
    allow: "builtinTools.web.allow",
    ask: "builtinTools.web.ask",
    block: "builtinTools.web.block",
    blockTool: "builtinTools.web.blockTool",
    askShell: "builtinTools.web.askShell",
    blockShell: "builtinTools.web.blockShell",
    blockShellAsk: "builtinTools.web.blockShellAsk",
  },
} as const;
const WORDS = { shell: SHELL, ...BESIDE_SHELL };
const GROUPS = [
  "shell",
  "file_edit",
  "web",
] as const satisfies readonly BuiltinToolGroup[];

type Some = { readonly [Group in BuiltinToolGroup]?: ToolPermission };
type Save = {
  readonly permissions: Some;
  readonly expected_permissions: Some;
};

const AMBER = "text-(color:--werft-tone-caution-fg)";

/**
 * What a value does: in plain words, or what the shell still does in its
 * place, which is `open`.
 */
function saidOf(
  t: Translate,
  group: BuiltinToolGroup,
  values: BuiltinToolPermissions,
): { readonly text: string; readonly open: boolean } {
  const value = values[group];
  if (group === "shell" || value === "allow" || values.shell === "block")
    return { text: t(WORDS[group][value]), open: false };
  const words = BESIDE_SHELL[group];
  if (value === "ask")
    return values.shell === "allow"
      ? { text: t(words.askShell), open: true }
      : { text: t(words.ask), open: false };
  return {
    text: t(values.shell === "allow" ? words.blockShell : words.blockShellAsk),
    open: true,
  };
}

/**
 * What the agent may do with the tools every agent comes with. What the shell
 * still does of one that is not allowed stands in that one's row.
 */
export function AgentBuiltinToolsSection({
  agentId,
  settingsId,
}: {
  readonly agentId: string;
  readonly settingsId: string | null;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const manages = useManagesAgent();
  const saidWithUndo = useUndoNotice();
  const refusalId = useId();
  const phone = useMediaQuery(PHONE_QUERY, false);
  const params = { path: { id: agentId } };
  const queryKey = scopedKey(client, "agent-builtin-tools", agentId);
  const read = useQuery<AgentBuiltinTools, ApiError>({
    queryKey,
    queryFn: () =>
      unwrap(client.GET("/v1/agents/{id}/builtin-tools", { params })),
    retry: false,
  });
  const rules = useAllowRules({ kind: "agent", id: agentId, settingsId });
  // Which of the two texts holds is known once this is answered; while it
  // can't be told, neither is said.
  const modeUnread = rules.data === undefined && rules.error === null;
  const inAutoMode = rules.data?.inAutoMode ?? null;
  const save = useMutation<AgentBuiltinTools, ApiError, Save>({
    mutationFn: (body) =>
      unwrap(client.PUT("/v1/agents/{id}/builtin-tools", { params, body })),
    onSuccess: (answer) => cache.setQueryData(queryKey, answer),
    onError: () => cache.invalidateQueries({ queryKey }),
  });
  const title = t("toolPermission.title");
  if (!read.data || modeUnread)
    return (
      <SettingsSection title={title}>
        {read.isError ? (
          <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
        ) : (
          <StatusScreen kind="loading" />
        )}
      </SettingsSection>
    );
  const saved = read.data.permissions;
  // A pick shows at once; refused, it goes back.
  const picked: Some = save.isPending ? save.variables.permissions : {};
  const values: BuiltinToolPermissions = {
    shell: picked.shell ?? saved.shell,
    file_edit: picked.file_edit ?? saved.file_edit,
    web: picked.web ?? saved.web,
  };
  const set = (group: BuiltinToolGroup, value: ToolPermission) => {
    const body = {
      permissions: { [group]: value },
      expected_permissions: { [group]: saved[group] },
    };
    save.mutate(body, {
      onSuccess: () =>
        saidWithUndo(
          t("builtinTools.saved", {
            name: t(WORDS[group].name),
            value: t(PERMISSION_NAMES[value]),
          }),
          () =>
            save.mutate({
              permissions: body.expected_permissions,
              expected_permissions: body.permissions,
            }),
        ),
    });
  };
  const hintOf = (group: BuiltinToolGroup, value: ToolPermission) => {
    const would = saidOf(t, group, { ...values, [group]: value });
    if (!would.open || group === "shell") return would.text;
    const words = BESIDE_SHELL[group];
    return (
      <>
        {t(value === "block" ? words.blockTool : words[value])}
        <span className={`flex items-center gap-1 ${AMBER}`}>
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
          {would.text}
        </span>
      </>
    );
  };
  return (
    <SettingsSection
      title={title}
      description={
        inAutoMode === null
          ? undefined
          : t(inAutoMode ? "builtinTools.about" : "builtinTools.otherModel")
      }
      result={
        save.error ? (
          <RefusalNote id={refusalId}>
            {isApiError(save.error, "VERSION_MISMATCH")
              ? t("workspaceMcp.error.VERSION_MISMATCH")
              : agentRefusal(t, save.error, role)}
          </RefusalNote>
        ) : null
      }
      rows={GROUPS.map((group) => {
        const said = saidOf(t, group, values);
        return (
          <SettingRow
            key={group}
            title={t(WORDS[group].name)}
            description={
              said.open ? <span className={AMBER}>{said.text}</span> : said.text
            }
            // On a PC the description beside the buttons says it.
            warning={phone && said.open ? t("builtinTools.besides") : undefined}
            locked={manages ? undefined : t("guard.only.agentManager")}
            choice={{
              side: true,
              size: "sm",
              value: values[group],
              options: PERMISSIONS.map((value) => ({
                value,
                label: t(PERMISSION_NAMES[value]),
                hint: hintOf(group, value),
              })),
              onChange: (value) => set(group, value as ToolPermission),
              busy: save.isPending,
              refusedBy:
                save.error && group in save.variables.permissions
                  ? refusalId
                  : undefined,
            }}
          />
        );
      })}
    />
  );
}
