import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import type { WorkspaceMcpToolDefault } from "@werft-ai/contracts";
import {
  Button,
  Code,
  DangerZoneRow,
  formatTimestamp,
  KeyValueList,
  OpenRow,
  PageHeadPart,
  RowAction,
  RowList,
  RowListItem,
  SegmentedControl,
  SegmentedControlItem,
  SettingRow,
  SettingsSection,
  StatusText,
  Link as TextLink,
} from "@werft-ai/ui";
import { useEffect, useState } from "react";
import { ChoiceWindow } from "../components/choice-window.tsx";
import {
  ConnectionPage,
  ConnectionParts,
  ConnectionSection,
} from "../components/connection-page.tsx";
import { OutcomeLine } from "../components/outcome.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { DriveConnect, type DriveStep } from "./google-drive-connect.tsx";
import { DriveFolder, DriveSlidesOff } from "./google-drive-folder.tsx";
import {
  ReadToolsAgain,
  RemovalDialogs,
  ServerToolChanges,
  ServerToolRules,
  StoppedNotices,
  useMcpServerActions,
} from "./mcp-server-actions.tsx";
import {
  LayerBoxes,
  type ListedMcpServer,
  layersText,
  MCP_STATE_DOT,
} from "./workspace-mcp-servers.tsx";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The sign-in's setup page just saved its client, announced once. */
    readonly driveSignInSaved?: boolean;
  }
}

const RANGES = [
  ["read_only", "drive.range.read"],
  ["allow_all", "drive.range.all"],
] as const satisfies readonly (readonly [WorkspaceMcpToolDefault, string])[];

type Window = "account" | "agents" | "layers";

/** Google Drive's own page: its accounts, the sign-in they use, and what is allowed. */
export function GoogleDriveServer({
  server,
}: {
  readonly server: ListedMcpServer;
}) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const actions = useMcpServerActions(server);
  const { busy, setOutcome } = actions;
  const saved = useLocation({
    select: (location) => location.state.driveSignInSaved === true,
  });
  useEffect(() => {
    if (!saved) return;
    setOutcome({ kind: "notice", text: t("drive.setup.saved") });
    // Said once: a reload or Back does not bring it over newer news.
    void navigate({
      to: ".",
      replace: true,
      state: ({ driveSignInSaved: _, ...rest }) => rest,
    });
  }, [saved, setOutcome, navigate, t]);
  const [step, setStep] = useState<DriveStep | null>(null);
  const [window, setWindow] = useState<Window | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [showsTools, setShowsTools] = useState(false);
  const { connection } = server;
  const { state, account } = connection;
  const clientId = server.oauth?.client_id ?? null;
  // Each row's button is spoken with the row it stands in, then what it shows.
  const connectAction = t(
    actions.leaving ? "workspaceMcp.connecting" : "drive.connect",
  );
  const signInAction = t(
    clientId === null ? "drive.signIn.prepare" : "drive.signIn.change",
  );
  // An API from before the field sends none, and takes all three.
  const takes = (layer: "workspace" | "agent" | "user") =>
    server.connection_layers?.includes(layer) ?? true;
  const open = (next: Window) => (event: { currentTarget: HTMLElement }) => {
    setOutcome(null);
    setOpener(event.currentTarget);
    setWindow(next);
  };
  const connect = (event: { currentTarget: HTMLElement }) => {
    setOutcome(null);
    setOpener(event.currentTarget);
    setStep("how");
  };
  const setUp = () =>
    void navigate({
      to: "/settings/workspace/mcp-servers/$serverId/sign-in",
      params: { serverId: server.id },
    });
  const stateText = (
    <StatusText status={MCP_STATE_DOT[state]}>
      {t(`workspaceMcp.state.${state}`)}
    </StatusText>
  );

  // What was filled in to connect it, out of the way once it is connected.
  const settled =
    clientId !== null && (!takes("workspace") || state === "active");
  const setup = (
    <SettingsSection
      titleAs="h3"
      title={t("drive.signIn")}
      rows={
        <>
          <SettingRow
            title={t(
              clientId === null
                ? "drive.signIn.notReady"
                : "drive.signIn.ready",
            )}
            description={
              clientId === null ? (
                t("drive.signIn.notReadyBody")
              ) : (
                <Code className="wrap-anywhere">{clientId}</Code>
              )
            }
            actions={
              <RowAction
                aria-label={`${t("drive.signIn")}: ${signInAction}`}
                disabled={busy}
                onClick={setUp}
              >
                {signInAction}
              </RowAction>
            }
          />
          {server.connection_layers ? (
            <SettingRow
              title={t("workspaceMcp.layers")}
              description={layersText(t, server.connection_layers) || "—"}
              actions={
                <RowAction
                  disabled={busy}
                  aria-label={t("workspaceMcp.layersFor", {
                    name: actions.name,
                  })}
                  onClick={open("layers")}
                >
                  {t("workspaceMcp.change")}
                </RowAction>
              }
            />
          ) : null}
          <SettingRow
            title={t("workspaceMcp.register.url")}
            description={<Code className="wrap-anywhere">{server.url}</Code>}
          />
        </>
      }
    />
  );

  return (
    <>
      <PageHeadPart at="aside">{stateText}</PageHeadPart>
      <ConnectionPage
        status={
          <div className="flex flex-col gap-3 empty:hidden">
            <OutcomeLine outcome={actions.outcome} live />
            <StoppedNotices server={server} manualClient />
            <ServerToolChanges server={server} actions={actions} />
          </div>
        }
        target={{
          id: "mcp-tools",
          title: "workspaceMcp.toolRules.title",
          body: (
            <ConnectionParts>
              <SettingsSection
                titleAs="h3"
                title={t("workspaceMcp.toolRules.title")}
                rows={
                  <>
                    <SettingRow
                      stackOnPhone
                      title={t("drive.range")}
                      description={t("drive.range.body")}
                      actions={
                        <SegmentedControl
                          aria-label={t("drive.range")}
                          value={server.tool_default}
                          onValueChange={(next) => {
                            if (busy || next === server.tool_default) return;
                            const chosen = Object.fromEntries(
                              server.tools.flatMap(({ name, choice }) =>
                                choice ? [[name, choice]] : [],
                              ),
                            );
                            actions.saveRules(
                              {
                                tool_default: next as WorkspaceMcpToolDefault,
                                tool_choices: chosen,
                                expected_tool_default: server.tool_default,
                                expected_tool_choices: chosen,
                              },
                              () => {},
                            );
                          }}
                        >
                          {RANGES.map(([value, label]) => (
                            <SegmentedControlItem key={value} value={value}>
                              {t(label)}
                            </SegmentedControlItem>
                          ))}
                        </SegmentedControl>
                      }
                    />
                    <SettingRow
                      title={t("drive.range.each")}
                      description={t("drive.range.eachCount", {
                        count: String(server.tools.length),
                      })}
                      actions={
                        <RowAction
                          aria-expanded={showsTools}
                          onClick={() => setShowsTools(!showsTools)}
                        >
                          {t(
                            showsTools
                              ? "drive.range.hide"
                              : "drive.range.show",
                          )}
                        </RowAction>
                      }
                    />
                    {state === "active" ? (
                      <DriveSlidesOff
                        kind="workspace"
                        tools={server.tools}
                        readAgain={
                          <ReadToolsAgain server={server} actions={actions} />
                        }
                      />
                    ) : null}
                  </>
                }
                foot={
                  showsTools ? null : (
                    <OutcomeLine outcome={actions.rulesOutcome} live />
                  )
                }
              />
              {showsTools ? (
                <ServerToolRules server={server} actions={actions} each />
              ) : null}
            </ConnectionParts>
          ),
        }}
        features={
          state === "active" && {
            id: "mcp-files",
            title: "drive.newFiles",
            body: (
              <ConnectionSection
                rows={
                  <DriveFolder
                    serverId={server.id}
                    subject={{ kind: "workspace" }}
                    connectedAt={connection.connected_at}
                    onOutcome={setOutcome}
                  />
                }
              />
            ),
          }
        }
        app={{
          id: "mcp-connection",
          title: "workspaceMcp.connection",
          body: (
            <ConnectionParts>
              <SettingsSection
                titleAs="h3"
                title={t("drive.accounts")}
                description={t("drive.accounts.body")}
                rows={
                  <>
                    {!takes("workspace") ? (
                      <SettingRow
                        title={t("workspaceMcp.layer.workspace")}
                        description={t("drive.layerOff")}
                      />
                    ) : state === "none" ? (
                      <SettingRow
                        title={t("workspaceMcp.layer.workspace")}
                        badge={stateText}
                        description={t("drive.workspace.none")}
                        actions={
                          <RowAction
                            variant="default"
                            disabled={busy}
                            aria-label={`${t("workspaceMcp.layer.workspace")}: ${connectAction}`}
                            onClick={connect}
                          >
                            {connectAction}
                          </RowAction>
                        }
                      />
                    ) : (
                      <OpenRow
                        inset
                        title={t("workspaceMcp.layer.workspace")}
                        badge={stateText}
                        description={
                          state === "needs_reauth"
                            ? t("drive.workspace.again")
                            : (account?.email ?? t("drive.details.noEmail"))
                        }
                        onOpen={open("account")}
                      />
                    )}
                    {takes("agent") && server.agents ? (
                      <OpenRow
                        inset
                        title={t("workspaceMcp.layer.agent")}
                        description={t("drive.agent")}
                        onOpen={open("agents")}
                      />
                    ) : (
                      <SettingRow
                        title={t("workspaceMcp.layer.agent")}
                        description={t(
                          takes("agent") ? "drive.agent" : "drive.layerOff",
                        )}
                      />
                    )}
                    <SettingRow
                      title={t("workspaceMcp.layer.user")}
                      description={t(
                        !takes("user")
                          ? "drive.layerOff"
                          : clientId === null
                            ? "drive.person.notReady"
                            : "drive.person.ready",
                      )}
                    />
                  </>
                }
              />
              {settled ? null : setup}
            </ConnectionParts>
          ),
        }}
        advanced={
          settled && {
            id: "mcp-advanced",
            parts: [t("drive.signIn"), t("workspaceMcp.register.url")],
            ids: [],
            body: setup,
          }
        }
        danger={{
          id: "mcp-danger",
          body: (
            <DangerZoneRow
              title={t("workspaceMcp.deleteTitle", { name: actions.name })}
              actionName={t("workspaceMcp.deleteFor", { name: actions.name })}
              description={t("workspaceMcp.deleteConsequence")}
              actionLabel={t("workspaceMcp.delete")}
              disabled={busy}
              onAction={() => actions.setRemoving("delete")}
            />
          ),
        }}
      />
      <ChoiceWindow
        open={window === "account"}
        onClose={() => setWindow(null)}
        opener={opener}
        title={t("workspaceMcp.layer.workspace")}
        actions={
          <>
            {account?.service_account && state === "active" ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setWindow(null);
                  setStep("share");
                }}
              >
                {t("drive.details.folders")}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setWindow(null);
                setStep("how");
              }}
            >
              {t("drive.details.again")}
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={busy}
              onClick={() => {
                setWindow(null);
                actions.setRemoving("disconnect");
              }}
            >
              {t("personalMcp.disconnect")}
            </Button>
          </>
        }
      >
        <KeyValueList
          variant="grid"
          stack="sm"
          items={[
            {
              label: t("drive.details.email"),
              value: (
                <span className="wrap-anywhere">
                  {account?.email ?? t("drive.details.noEmail")}
                </span>
              ),
            },
            {
              label: t("drive.details.kind"),
              value: t(
                account?.service_account ? "drive.key" : "drive.details.google",
              ),
            },
            {
              label: t("workspaceMcp.connectedBy"),
              value:
                connection.connected_by?.display_name ??
                t("workspaceMcp.actingAs.unknown"),
            },
            ...(connection.connected_at
              ? [
                  {
                    label: t("workspaceMcp.connectedAt"),
                    value: formatTimestamp(connection.connected_at, locale),
                  },
                ]
              : []),
          ]}
        />
      </ChoiceWindow>
      <ChoiceWindow
        open={window === "agents"}
        onClose={() => setWindow(null)}
        opener={opener}
        title={t("workspaceMcp.layer.agent")}
        description={t("drive.agent.pick")}
      >
        <RowList
          variant="joined"
          aria-label={t("usingAgents.title")}
          className="max-h-80 overflow-y-auto"
        >
          {(server.agents ?? []).map((agent) => (
            <RowListItem key={agent.id}>
              <TextLink asChild variant="table">
                <Link
                  to="/agents/$id"
                  params={{ id: agent.id }}
                  search={{ tab: "mcp" }}
                  className="wrap-anywhere"
                >
                  {agent.name}
                </Link>
              </TextLink>
            </RowListItem>
          ))}
          {server.agents?.length === 0 ? (
            <RowListItem>{t("usingAgents.none")}</RowListItem>
          ) : null}
        </RowList>
      </ChoiceWindow>
      <LayerBoxes
        server={server}
        open={window === "layers"}
        onClose={() => setWindow(null)}
        onOutcome={setOutcome}
        opener={opener}
      />
      <DriveConnect
        step={step}
        onStep={setStep}
        serverId={server.id}
        subject={{ kind: "workspace" }}
        email={account?.email}
        googleBody={t(
          clientId === null ? "drive.google.prepare" : "drive.google.workspace",
        )}
        onGoogle={() => {
          setStep(null);
          if (clientId === null) setUp();
          else actions.signIn();
        }}
        onConnected={(connected) => {
          if (connected.kind === "workspace")
            actions.connected(
              connected.server.connection.account?.email ?? actions.name,
            );
        }}
        opener={opener}
      />
      <RemovalDialogs
        server={server}
        actions={actions}
        consequence={t("drive.disconnect")}
      />
    </>
  );
}
