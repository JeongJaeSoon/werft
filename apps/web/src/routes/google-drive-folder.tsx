import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ApiClient,
  type ApiError,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import type { McpDefaultFolder, McpFolder } from "@werft-ai/contracts";
import { OPTIONAL_MCP_PARTS } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  RadioGroup,
  RadioGroupItem,
  RowAction,
  SearchInput,
  SettingRow,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useId, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { useRole } from "../auth/guard.tsx";
import { ChoiceWindow } from "../components/choice-window.tsx";
import type { Outcome } from "../components/outcome.tsx";
import { SEARCH_MAX, useSearchTerm } from "../components/search-term.ts";
import { type Translate, useI18n } from "../i18n/i18n.tsx";
import {
  type DriveSubject,
  GOOGLE_CLOUD,
  OutsideLink,
} from "./google-drive-connect.tsx";
import { workspaceMcpRefusal } from "./workspace-mcp-servers.tsx";

const NONE = "none";

const readFolder = (
  client: ApiClient,
  serverId: string,
  subject: DriveSubject,
) =>
  unwrap(
    subject.kind === "workspace"
      ? client.GET("/v1/workspace/mcp-servers/{id}/default-folder", {
          params: { path: { id: serverId } },
        })
      : client.GET(
          "/v1/agents/{id}/mcp/workspace-servers/{server_id}/default-folder",
          {
            params: { path: { id: subject.agentId, server_id: serverId } },
          },
        ),
  );

const readChoices = (
  client: ApiClient,
  serverId: string,
  subject: DriveSubject,
  name: string | undefined,
) => {
  const query = name === undefined ? {} : { name };
  return unwrap(
    subject.kind === "workspace"
      ? client.GET("/v1/workspace/mcp-servers/{id}/folder-choices", {
          params: { path: { id: serverId }, query },
        })
      : client.GET(
          "/v1/agents/{id}/mcp/workspace-servers/{server_id}/folder-choices",
          {
            params: {
              path: { id: subject.agentId, server_id: serverId },
              query,
            },
          },
        ),
  );
};

const putFolder = (
  client: ApiClient,
  serverId: string,
  subject: DriveSubject,
  body: { folder_id: string | null; expected_folder_id: string | null },
) =>
  unwrap(
    subject.kind === "workspace"
      ? client.PUT("/v1/workspace/mcp-servers/{id}/default-folder", {
          params: { path: { id: serverId } },
          body,
        })
      : client.PUT(
          "/v1/agents/{id}/mcp/workspace-servers/{server_id}/default-folder",
          {
            params: { path: { id: subject.agentId, server_id: serverId } },
            body,
          },
        ),
  );

/** Who can open what is in a folder, or that it could not be read. */
function readersText(t: Translate, readers: McpFolder["readers"]): string {
  if (readers === null) return t("drive.folder.unread");
  const who = [
    ...(readers.anyone ? [t("drive.folder.anyone")] : []),
    ...readers.domains.map((name) => t("drive.folder.domain", { name })),
    ...readers.groups.map((name) => t("drive.folder.group", { name })),
    ...(readers.people > 0
      ? [t("drive.folder.people", { count: readers.people })]
      : []),
  ];
  return t("drive.folder.readers", { who: who.join(", ") });
}

/** A row of the workspace's page, or a line under an agent's account. */
function DriveLine({
  kind,
  title,
  description,
  actions,
  stackOnPhone = false,
}: {
  readonly kind: DriveSubject["kind"];
  readonly title: string;
  readonly description: ReactNode;
  readonly actions: ReactNode;
  readonly stackOnPhone?: boolean;
}) {
  return kind === "workspace" ? (
    <SettingRow
      stackOnPhone={stackOnPhone}
      title={title}
      description={description}
      actions={actions}
    />
  ) : (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t pt-3">
      <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
        <Text as="span" weight="medium">
          {title}
        </Text>
        <Text as="span" variant="meta">
          {description}
        </Text>
      </div>
      <div className="flex flex-wrap gap-1">{actions}</div>
    </div>
  );
}

/** Says which APIs slides still need, where none of their tools were read. */
export function DriveSlidesOff({
  kind,
  tools,
  readAgain,
}: {
  readonly kind: DriveSubject["kind"];
  readonly tools: readonly { readonly name: string }[];
  readonly readAgain?: ReactNode;
}) {
  const { t } = useI18n();
  if (
    tools.length === 0 ||
    tools.some(({ name }) => OPTIONAL_MCP_PARTS.slides?.includes(name))
  )
    return null;
  return (
    <DriveLine
      kind={kind}
      stackOnPhone
      title={t("drive.slides")}
      description={t("drive.slides.body")}
      actions={
        <>
          <OutsideLink href={GOOGLE_CLOUD.slides}>
            {t("drive.apis.open")}
          </OutsideLink>
          {readAgain}
        </>
      }
    />
  );
}

/**
 * The folder a connected account's new files go to, and the window that picks
 * it. Shown to whoever manages that account.
 */
export function DriveFolder({
  serverId,
  subject,
  connectedAt,
  onOutcome,
}: {
  readonly serverId: string;
  readonly subject: DriveSubject;
  /** Another connection keeps another folder. */
  readonly connectedAt: string | null;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const queryKey = scopedKey(
    client,
    "google-drive-default-folder",
    serverId,
    subject.kind === "agent" ? subject.agentId : null,
    connectedAt,
  );
  const read = useQuery<McpDefaultFolder, ApiError>({
    queryKey,
    queryFn: () => readFolder(client, serverId, subject),
    retry: false,
  });
  const folder = read.data?.folder;
  const title = t("drive.folder");
  const description = read.isError ? (
    workspaceMcpRefusal(t, read.error, role)
  ) : folder === undefined ? (
    t("drive.folder.reading")
  ) : folder === null ? (
    t("drive.folder.none")
  ) : (
    <>
      <span className="block wrap-anywhere">
        {t(
          folder.writable === false ? "drive.folder.closed" : "drive.folder.on",
          {
            name: folder.name,
          },
        )}
      </span>
      <span className="block wrap-anywhere">
        {readersText(t, folder.readers)}
      </span>
    </>
  );
  const label = t(folder ? "drive.folder.change" : "drive.folder.pick");
  const action = (
    <RowAction
      aria-label={`${title}: ${label}`}
      disabled={folder === undefined}
      onClick={(event) => {
        onOutcome(null);
        setOpener(event.currentTarget);
        setOpen(true);
      }}
    >
      {label}
    </RowAction>
  );
  return (
    <>
      <DriveLine
        kind={subject.kind}
        title={title}
        description={description}
        actions={action}
      />
      {open && folder !== undefined ? (
        <FolderWindow
          serverId={serverId}
          subject={subject}
          current={folder}
          opener={opener}
          onClose={() => setOpen(false)}
          onStale={() => void read.refetch()}
          onSaved={(saved) => {
            cache.setQueryData<McpDefaultFolder>(queryKey, { folder: saved });
            setOpen(false);
            onOutcome({
              kind: "notice",
              text:
                saved === null
                  ? t("drive.folder.savedNone")
                  : t("drive.folder.saved", { name: saved.name }),
            });
          }}
        />
      ) : null}
    </>
  );
}

function FolderWindow({
  serverId,
  subject,
  current,
  opener,
  onClose,
  onStale,
  onSaved,
}: {
  readonly serverId: string;
  readonly subject: DriveSubject;
  readonly current: McpFolder | null;
  readonly opener: HTMLElement | null;
  readonly onClose: () => void;
  /** Someone else changed it since: read what is saved now. */
  readonly onStale: () => void;
  readonly onSaved: (folder: McpFolder | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const itemId = useId();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<McpFolder | null | undefined>();
  const name = useSearchTerm(query);
  const chosen = picked === undefined ? current : picked;
  const choices = useQuery<Awaited<ReturnType<typeof readChoices>>, ApiError>({
    queryKey: scopedKey(
      client,
      "google-drive-folder-choices",
      serverId,
      subject.kind === "agent" ? subject.agentId : null,
      name ?? null,
    ),
    queryFn: () => readChoices(client, serverId, subject, name),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    placeholderData: keepPreviousData,
  });
  const save = useMutation<
    Awaited<ReturnType<typeof putFolder>>,
    ApiError,
    string | null
  >({
    mutationFn: (id) =>
      putFolder(client, serverId, subject, {
        folder_id: id,
        expected_folder_id: current?.id ?? null,
      }),
    onSuccess: (answer) => onSaved(answer.folder),
    onError: (error) => {
      if (!isApiError(error, "VERSION_MISMATCH")) return;
      setPicked(undefined);
      onStale();
    },
  });
  const found = choices.data?.folders ?? [];
  // The one chosen stays in sight, whatever the search leaves out.
  const listed =
    chosen === null || found.some(({ id }) => id === chosen.id)
      ? found
      : [chosen, ...found];
  const refusal = save.error ?? choices.error;
  const row = (value: string, label: string, hint: string) => (
    <Field key={value} orientation="horizontal" className="py-2 max-md:py-3">
      <RadioGroupItem id={`${itemId}-${value}`} value={value} />
      <FieldContent>
        <FieldLabel htmlFor={`${itemId}-${value}`} className="wrap-anywhere">
          {label}
        </FieldLabel>
        <FieldDescription className="wrap-anywhere">{hint}</FieldDescription>
      </FieldContent>
    </Field>
  );
  return (
    <ChoiceWindow
      open
      onClose={onClose}
      opener={opener}
      title={t("drive.folder")}
      description={t("drive.folder.about")}
      error={refusal ? workspaceMcpRefusal(t, refusal, role) : null}
      busy={save.isPending}
      wide
      closeLabel={t("common.cancel")}
      actions={
        <Button
          type="button"
          aria-disabled={save.isPending || undefined}
          onClick={() => {
            if (save.isPending) return;
            if (chosen?.id === current?.id) onClose();
            else save.mutate(chosen?.id ?? null);
          }}
        >
          {t(save.isPending ? "settings.saving" : "settings.save")}
        </Button>
      }
    >
      <SearchInput
        type="search"
        aria-label={t("drive.folder.search")}
        placeholder={t("drive.folder.search")}
        maxLength={SEARCH_MAX}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <RadioGroup
        aria-label={t("drive.folder")}
        value={chosen?.id ?? NONE}
        disabled={save.isPending}
        onValueChange={(id) =>
          setPicked(listed.find((folder) => folder.id === id) ?? null)
        }
        className="block max-h-80 overflow-y-auto"
      >
        {row(NONE, t("drive.folder.no"), t("drive.folder.noBody"))}
        {listed.map(({ id, name: label, shared_drive, readers }) =>
          row(
            id,
            label,
            [
              ...(shared_drive ? [t("drive.folder.sharedDrive")] : []),
              readersText(t, readers),
            ].join(" · "),
          ),
        )}
      </RadioGroup>
      <Text as="p" variant="sub" aria-live="polite">
        {choices.isPending
          ? t("drive.folder.reading")
          : choices.data === undefined
            ? null
            : choices.data.more
              ? t("drive.folder.more")
              : found.length > 0
                ? null
                : t(
                    name === undefined
                      ? "drive.folder.noChoice"
                      : "drive.folder.noMatch",
                  )}
      </Text>
    </ChoiceWindow>
  );
}
