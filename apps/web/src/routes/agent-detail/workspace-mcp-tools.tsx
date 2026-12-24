import type { AgentWorkspaceMcpServer } from "@werft-ai/contracts";
import {
  Badge,
  Checkbox,
  Code,
  Field,
  FieldLabel,
  RowLines,
  RowList,
  RowListItem,
  Text,
} from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { useId } from "react";
import { useI18n } from "../../i18n/i18n.tsx";
import { TOOL_DEFAULT_LINE } from "../workspace-mcp-tools.tsx";

/**
 * The server's tools as the workspace leaves them, and the ones this agent
 * blocks on top. An agent only narrows: a tool the workspace blocks has no
 * control here.
 */
export function AgentWorkspaceMcpTools({
  server,
  locked,
  busy,
  onBlock,
}: {
  readonly server: AgentWorkspaceMcpServer;
  readonly locked: boolean;
  readonly busy: boolean;
  /** Every tool of the server the agent blocks once this is saved. */
  readonly onBlock: (blocked: readonly string[]) => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  if (server.tools.length === 0) return null;
  const blocked = server.tools
    .filter((tool) => tool.agent_blocked)
    .map((tool) => tool.name);
  return (
    <details className="group flex flex-col" aria-labelledby={titleId}>
      <summary className="flex min-h-7 w-fit cursor-pointer list-none items-center gap-2 rounded-control [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        <Text as="span" weight="medium" id={titleId}>
          {t("agentWorkspaceMcp.tools.title")}
        </Text>
      </summary>
      <div className="flex flex-col gap-3 pt-2">
        <Text as="p" variant="sub">
          {t(TOOL_DEFAULT_LINE[server.tool_default])}
        </Text>
        <Text as="p" variant="meta">
          {t("agentWorkspaceMcp.tools.hint")}
        </Text>
        <RowList
          variant="joined"
          aria-label={t("agentWorkspaceMcp.tools.list", { name: server.name })}
        >
          {server.tools.map((tool) => (
            <RowListItem key={tool.name}>
              <RowLines>
                <div className="flex flex-wrap items-center gap-2">
                  <Code className="wrap-anywhere">{tool.name}</Code>
                  <Badge variant={tool.read_only ? "blue" : "amber"}>
                    {`${t("workspaceMcp.toolRules.column.hint")}: ${t(
                      tool.read_only
                        ? "workspaceMcp.toolRules.hint.read"
                        : "workspaceMcp.toolRules.hint.write",
                    )}`}
                  </Badge>
                  {tool.agent_account_only ? (
                    <Badge variant="gray">
                      {t("workspaceMcp.toolRules.agentAccountOnly")}
                    </Badge>
                  ) : null}
                </div>
              </RowLines>
              {tool.workspace_allowed ? (
                <Field orientation="horizontal" className="w-fit">
                  <Checkbox
                    aria-label={t("agentWorkspaceMcp.tools.blockFor", {
                      name: tool.name,
                    })}
                    checked={tool.agent_blocked}
                    disabled={locked}
                    aria-disabled={busy || undefined}
                    onCheckedChange={(next) => {
                      if (busy) return;
                      onBlock(
                        next === true
                          ? [...blocked, tool.name]
                          : blocked.filter((name) => name !== tool.name),
                      );
                    }}
                  />
                  <FieldLabel className="font-normal">
                    {t("agentWorkspaceMcp.tools.block")}
                  </FieldLabel>
                </Field>
              ) : (
                <Badge variant="gray">
                  {t("agentWorkspaceMcp.tools.workspaceBlocked")}
                </Badge>
              )}
            </RowListItem>
          ))}
        </RowList>
      </div>
    </details>
  );
}
