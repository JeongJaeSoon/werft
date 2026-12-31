import { useMutation, useQuery } from "@tanstack/react-query";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  AgentWorkspaceMcpServerList,
  WorkspaceMcpServer,
} from "@werft-ai/contracts";
import { GOOGLE_DRIVE_MCP, SERVICE_ACCOUNT_KEY_FILE_MAX } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  ChoiceList,
  Code,
  CopyButton,
  Link,
  OpenRow,
  RowLines,
  RowList,
  RowListItem,
  Text,
} from "@werft-ai/ui";
import { ExternalLink } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { useRole } from "../auth/guard.tsx";
import { ChoiceWindow } from "../components/choice-window.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { workspaceMcpRefusal } from "./workspace-mcp-servers.tsx";

/** Whose account on Google Drive a window connects. A person's has a window of its own. */
export type DriveSubject =
  | { readonly kind: "workspace" }
  | { readonly kind: "agent"; readonly agentId: string };

/** `how` picks a way in, `key` takes a service account's, `share` its folders. */
export type DriveStep = "how" | "key" | "share";

const CLOUD = "https://console.cloud.google.com";
const API_HOSTS = [
  ...[GOOGLE_DRIVE_MCP.url, ...Object.values(GOOGLE_DRIVE_MCP.parts)].map(
    (url) => new URL(url).host,
  ),
  "drive.googleapis.com",
  "docs.googleapis.com",
  "sheets.googleapis.com",
  "slides.googleapis.com",
];
const enable = (hosts: readonly string[]) =>
  `${CLOUD}/flows/enableapi?apiid=${hosts.join(",")}`;

/** Google Cloud's own pages for each step. */
export const GOOGLE_CLOUD = {
  projects: `${CLOUD}/projectselector2/home/dashboard`,
  apis: enable(API_HOSTS),
  /** The two a company that connected before slides came has not turned on. */
  slides: enable(API_HOSTS.filter((host) => host.startsWith("slides"))),
  audience: `${CLOUD}/auth/audience`,
  serviceAccounts: `${CLOUD}/iam-admin/serviceaccounts`,
} as const;

/** One step of something done in order, with what it opens or copies. */
export function StepRow({
  number,
  title,
  description,
  meta,
  action,
}: {
  readonly number: number;
  readonly title: string;
  readonly description?: string;
  readonly meta?: ReactNode;
  readonly action: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <RowListItem className="sm:flex-nowrap">
      <span
        aria-hidden="true"
        className="grid size-6 flex-none place-content-center self-start rounded-full bg-(--werft-color-tile) font-medium text-caption"
      >
        {number}
      </span>
      <RowLines className="max-sm:basis-[calc(100%-(--spacing(12)))]">
        <Text as="span" weight="medium">
          <span className="sr-only">{t("drive.step", { number })}. </span>
          {title}
        </Text>
        {description ? (
          <span className="text-description text-muted-foreground leading-5!">
            {description}
          </span>
        ) : null}
        {meta}
      </RowLines>
      <span className="flex-none max-sm:ms-9">{action}</span>
    </RowListItem>
  );
}

export function OutsideLink({
  href,
  children,
}: {
  readonly href: string;
  readonly children: string;
}) {
  const { t } = useI18n();
  return (
    <Button asChild variant="outline" size="sm">
      <Link
        href={href}
        target="_blank"
        newTabLabel={`(${t("drive.newTab")})`}
        className="text-foreground hover:no-underline"
      >
        {children}
        <ExternalLink aria-hidden="true" className="size-3.5" />
      </Link>
    </Button>
  );
}

export function ApisStep({ number }: { readonly number: number }) {
  const { t } = useI18n();
  return (
    <StepRow
      number={number}
      title={t("drive.apis")}
      description={t("drive.apis.body")}
      action={
        <OutsideLink href={GOOGLE_CLOUD.apis}>
          {t("drive.apis.open")}
        </OutsideLink>
      }
    />
  );
}

/** What a key's save answered, and the account it connected. */
export type DriveConnected =
  | { readonly kind: "workspace"; readonly server: WorkspaceMcpServer }
  | { readonly kind: "agent"; readonly servers: AgentWorkspaceMcpServerList };

async function putKey(
  client: ApiClient,
  serverId: string,
  subject: DriveSubject,
  key: string,
): Promise<DriveConnected> {
  if (subject.kind === "workspace")
    return {
      kind: "workspace",
      server: await unwrap(
        client.PUT("/v1/workspace/mcp-servers/{id}/service-account", {
          params: { path: { id: serverId } },
          body: { key },
        }),
      ),
    };
  const answer = await unwrap(
    client.PUT(
      "/v1/agents/{id}/mcp/workspace-servers/{server_id}/service-account",
      {
        params: { path: { id: subject.agentId, server_id: serverId } },
        body: { key },
      },
    ),
  );
  return { kind: "agent", servers: answer.servers };
}

const readFolders = (
  client: ApiClient,
  serverId: string,
  subject: DriveSubject,
) =>
  unwrap(
    subject.kind === "workspace"
      ? client.GET("/v1/workspace/mcp-servers/{id}/folders", {
          params: { path: { id: serverId } },
        })
      : client.GET(
          "/v1/agents/{id}/mcp/workspace-servers/{server_id}/folders",
          {
            params: { path: { id: subject.agentId, server_id: serverId } },
          },
        ),
  );

/**
 * The windows that connect an account: how, then a service account's key and
 * the folders shared with it. One at a time, `step` says which.
 */
export function DriveConnect({
  step,
  onStep,
  serverId,
  subject,
  email,
  googleBody,
  googleDisabled = false,
  onGoogle,
  onConnected,
  opener,
}: {
  readonly step: DriveStep | null;
  readonly onStep: (step: DriveStep | null) => void;
  readonly serverId: string;
  readonly subject: DriveSubject;
  /** The connected account's address, to share folders with. */
  readonly email: string | undefined;
  readonly googleBody: string;
  /** Nobody can sign in yet, as `googleBody` then says. */
  readonly googleDisabled?: boolean;
  readonly onGoogle: () => void;
  readonly onConnected: (connected: DriveConnected) => void;
  readonly opener: HTMLElement | null;
}) {
  const { t } = useI18n();
  const close = () => onStep(null);
  return (
    <>
      <ChoiceWindow
        open={step === "how"}
        onClose={close}
        opener={opener}
        title={t(
          subject.kind === "workspace"
            ? "drive.connect.workspace"
            : "drive.connect.agent",
        )}
        closeLabel={t("common.cancel")}
      >
        <ChoiceList>
          <OpenRow
            title={t("drive.google")}
            description={googleBody}
            wrap
            disabled={googleDisabled}
            onOpen={onGoogle}
          />
          <OpenRow
            title={t("drive.key")}
            description={t("drive.key.body")}
            wrap
            onOpen={() => onStep("key")}
          />
        </ChoiceList>
      </ChoiceWindow>
      <KeyWindow
        open={step === "key"}
        onClose={close}
        serverId={serverId}
        subject={subject}
        onConnected={(connected) => {
          onConnected(connected);
          onStep("share");
        }}
        opener={opener}
      />
      <ShareWindow
        open={step === "share"}
        onClose={close}
        serverId={serverId}
        subject={subject}
        email={email}
        opener={opener}
      />
    </>
  );
}

function KeyWindow({
  open,
  onClose,
  serverId,
  subject,
  onConnected,
  opener,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly serverId: string;
  readonly subject: DriveSubject;
  readonly onConnected: (connected: DriveConnected) => void;
  readonly opener: HTMLElement | null;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation<DriveConnected, ApiError, File>({
    gcTime: 0,
    // The key is read here and goes nowhere but the request.
    mutationFn: async (picked) =>
      putKey(client, serverId, subject, await picked.text()),
    onSuccess: (connected) => {
      setFile(null);
      onConnected(connected);
    },
    onError: (refusal) => setError(workspaceMcpRefusal(t, refusal, role)),
  });
  return (
    <ChoiceWindow
      open={open}
      onClose={() => {
        setFile(null);
        setError(null);
        onClose();
      }}
      opener={opener}
      title={t("drive.key.title")}
      description={t("drive.key.about")}
      error={error}
      busy={save.isPending}
      wide
      closeLabel={t("common.cancel")}
      actions={
        <Button
          type="button"
          aria-disabled={file === null || save.isPending || undefined}
          onClick={() => {
            if (file === null || save.isPending) return;
            setError(null);
            save.mutate(file, { onSettled: () => save.reset() });
          }}
        >
          {t(save.isPending ? "drive.key.checking" : "drive.key.next")}
        </Button>
      }
    >
      <RowList variant="joined" aria-label={t("drive.key.title")}>
        <ApisStep number={1} />
        <StepRow
          number={2}
          title={t("drive.key.make")}
          description={t("drive.key.makeBody")}
          action={
            <OutsideLink href={GOOGLE_CLOUD.serviceAccounts}>
              {t("drive.key.open")}
            </OutsideLink>
          }
        />
        <StepRow
          number={3}
          title={t("drive.key.upload")}
          description={t("drive.key.uploadBody")}
          meta={
            <span aria-live="polite" className="wrap-anywhere leading-5!">
              {file === null
                ? null
                : t("drive.key.picked", { name: file.name })}
            </span>
          }
          action={
            <>
              <input
                ref={input}
                type="file"
                hidden
                accept=".json,application/json"
                aria-label={t("drive.key.upload")}
                onChange={(event) => {
                  const [picked] = event.currentTarget.files ?? [];
                  // The same file picked again after a refusal counts too.
                  event.currentTarget.value = "";
                  if (picked === undefined) return;
                  const fits = picked.size <= SERVICE_ACCOUNT_KEY_FILE_MAX;
                  setFile(fits ? picked : null);
                  setError(fits ? null : t("drive.key.tooLarge"));
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={save.isPending}
                onClick={() => input.current?.click()}
              >
                {t(file === null ? "drive.key.pick" : "drive.key.pickAgain")}
              </Button>
            </>
          }
        />
      </RowList>
    </ChoiceWindow>
  );
}

function ShareWindow({
  open,
  onClose,
  serverId,
  subject,
  email,
  opener,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly serverId: string;
  readonly subject: DriveSubject;
  readonly email: string | undefined;
  readonly opener: HTMLElement | null;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const folders = useQuery<Awaited<ReturnType<typeof readFolders>>, ApiError>({
    queryKey: scopedKey(
      client,
      "google-drive-folders",
      serverId,
      subject.kind === "agent" ? subject.agentId : null,
    ),
    queryFn: () => readFolders(client, serverId, subject),
    enabled: open,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  return (
    <ChoiceWindow
      open={open}
      onClose={onClose}
      opener={opener}
      title={t("drive.share")}
      description={t("drive.share.body")}
      error={
        folders.isError ? workspaceMcpRefusal(t, folders.error, role) : null
      }
      wide
      closeLabel={t("drive.done")}
      actions={
        <Button
          type="button"
          variant="outline"
          className="sm:order-first"
          aria-disabled={folders.isFetching || undefined}
          onClick={() => {
            if (!folders.isFetching) void folders.refetch();
          }}
        >
          {t(folders.isFetching ? "drive.share.checking" : "drive.share.check")}
        </Button>
      }
    >
      {email === undefined ? null : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border p-3">
          <Code className="wrap-anywhere">{email}</Code>
          <CopyButton
            value={email}
            label={t("drive.share.copy")}
            copiedLabel={t("drive.share.copied")}
            variant="outline"
            size="sm"
          />
        </div>
      )}
      <div className="flex flex-col gap-1">
        <Text as="p" weight="medium">
          {t("drive.share.newFiles")}
        </Text>
        <Text as="p" variant="sub">
          {t("drive.share.newFilesBody")}
        </Text>
      </div>
      <Text as="p" variant="sub">
        {t("drive.share.wait")}
      </Text>
      <div aria-live="polite" className="flex flex-col gap-2">
        {folders.data === undefined ? null : folders.data.folders.length ===
          0 ? (
          <Text as="p" variant="sub">
            {t("drive.share.none")}
          </Text>
        ) : (
          <>
            <RowList
              variant="joined"
              aria-label={t("drive.share.folders")}
              className="max-h-60 overflow-y-auto"
            >
              {folders.data.folders.map((folder, at) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: two folders may share a name
                <RowListItem key={at}>
                  <span className="wrap-anywhere">{folder}</span>
                </RowListItem>
              ))}
            </RowList>
            {folders.data.more ? (
              <Text as="p" variant="sub">
                {t("drive.share.more")}
              </Text>
            ) : null}
          </>
        )}
      </div>
    </ChoiceWindow>
  );
}
