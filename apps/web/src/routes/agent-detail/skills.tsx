import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  AgentSkillList,
  Skill,
  SkillAttachmentResponse,
  SkillVersion,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  APP_NAV_BESIDE,
  Badge,
  Button,
  Code,
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Field,
  FieldLabel,
  MoreLink,
  NativeSelect,
  NativeSelectOption,
  PageHeadPart,
  RowMenu,
  RowMenuItem,
  SettingsSection,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import {
  permissionReason,
  refusalText,
  useHasPermission,
  useRole,
} from "../../auth/guard.tsx";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../../components/outcome.tsx";
import { SkillSourceIcon } from "../../components/skill-source.tsx";
import { StatusScreen } from "../../components/status-screen.tsx";
import { type Translate, useI18n } from "../../i18n/i18n.tsx";
import { FormDialog } from "../settings-entries.tsx";
import {
  agentSkillsKey,
  agentSkillsQuery,
  attachable,
  type PutSkillAttachmentRequest,
  skillRefusalKey,
  skillsQuery,
  versionLabel,
} from "../skills-data.ts";

type AgentSkill = AgentSkillList["items"][number];

/** The version choice that names no version: whichever is current. */
const FOLLOW = "follow";

type Change =
  | { readonly name: string; readonly use: boolean }
  | { readonly name: string; readonly version: string };

const versionName = (t: Translate, version: SkillVersion) =>
  version.version === null ? versionLabel(t, version) : `v${version.version}`;

/** The skills this agent's sessions get, each with a switch that saves at once. */
export function AgentSkills({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const manages = useManagesAgent();
  const managesWorkspace = useHasPermission("workspace.manage");
  const attached = useQuery(agentSkillsQuery(client, agentId));
  // A reader of the list may be refused the library; the versions then only read.
  const libraryRead = useQuery(skillsQuery(client, manages));
  const library = libraryRead.data?.items ?? [];
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const refusal = (error: ApiError) => {
    const known = skillRefusalKey(error);
    return known ? t(known) : refusalText(t, error, "agent.manage", role);
  };
  const reread = () =>
    cache.invalidateQueries({ queryKey: agentSkillsKey(client, agentId) });
  const put = (name: string, body: PutSkillAttachmentRequest) =>
    unwrap(
      client.PUT("/v1/agents/{id}/skills/{name}", {
        params: { path: { id: agentId, name } },
        body,
      }),
    ) as Promise<SkillAttachmentResponse>;
  const remove = useMutation<SkillAttachmentResponse, ApiError, string>({
    mutationFn: (name) =>
      unwrap(
        client.DELETE("/v1/agents/{id}/skills/{name}", {
          params: { path: { id: agentId, name } },
        }),
      ) as Promise<SkillAttachmentResponse>,
    onMutate: () => setOutcome(null),
    onSuccess: (_answer, name) =>
      setOutcome({ kind: "notice", text: t("agentSkills.removed", { name }) }),
    onError: (error) => setOutcome({ kind: "error", text: refusal(error) }),
    onSettled: reread,
  });
  // The row is read again first and sent as what the change is made on: a
  // switch keeps the version someone else just picked, and never puts back a
  // skill someone else just took off. A skill that is off cannot follow, so
  // following would turn it on: that one is told, not saved.
  const change = useMutation<
    SkillAttachmentResponse | "gone" | "off",
    ApiError,
    Change
  >({
    mutationFn: async (next) => {
      const { items } = await cache.fetchQuery({
        ...agentSkillsQuery(client, agentId),
        staleTime: 0,
      });
      const row = items.find(
        ({ scope, name }) => scope === "agent" && name === next.name,
      );
      if (!row) return "gone";
      const expected_attachment = {
        version_id: row.version?.id ?? null,
        follows: row.follows,
        mode: row.mode,
      };
      if ("version" in next) {
        if (next.version !== FOLLOW)
          return put(next.name, {
            version_id: next.version,
            mode: row.mode,
            expected_attachment,
          });
        return row.mode === "required"
          ? put(next.name, {
              follow: true,
              mode: row.mode,
              expected_attachment,
            })
          : "off";
      }
      const version =
        row.version?.id ??
        // It follows a skill with no current version; off takes any of them.
        library.find(({ name }) => name === next.name)?.versions.at(-1)?.id;
      if (!version) return "gone";
      return put(next.name, {
        version_id: version,
        mode: next.use ? "required" : "forbidden",
        expected_attachment,
      });
    },
    onMutate: () => setOutcome(null),
    onSuccess: (answer, { name }) =>
      setOutcome(
        answer === "gone"
          ? { kind: "error", text: t("agentSkills.gone", { name }) }
          : answer === "off"
            ? { kind: "error", text: t("agentSkills.followOff", { name }) }
            : { kind: "notice", text: t("agentSkills.changed", { name }) },
      ),
    onError: (error) => setOutcome({ kind: "error", text: refusal(error) }),
    onSettled: reread,
  });

  const title = t("menu.skills");
  if (attached.isPending)
    return (
      <SettingsSection title={title}>
        <StatusScreen kind="loading" />
      </SettingsSection>
    );
  if (attached.isError)
    return (
      <SettingsSection title={title}>
        {isApiError(attached.error, "FORBIDDEN") ? (
          <Text variant="sub">{permissionReason(t, "agent.manage", role)}</Text>
        ) : (
          <LoadFailure
            error={attached.error}
            onRetry={() => void attached.refetch()}
          />
        )}
      </SettingsSection>
    );

  const { items } = attached.data;
  const busy = change.isPending || remove.isPending;
  const fromWorkspace = new Set(
    items.filter((item) => item.scope === "workspace").map(({ name }) => name),
  );
  return (
    <SettingsSection
      title={title}
      actions={
        <>
          {managesWorkspace ? (
            <MoreLink asChild size="control" arrow>
              <Link to="/settings/workspace/skills">
                {t("agentSkills.library")}
              </Link>
            </MoreLink>
          ) : null}
          {manages && libraryRead.data ? (
            <AddSkill
              choices={library.filter(
                (skill) =>
                  attachable(skill, "required").length > 0 &&
                  items.every(({ name }) => name !== skill.name),
              )}
              attach={put}
              refusal={refusal}
              onOpen={() => setOutcome(null)}
              onRefused={reread}
              onAdded={async (name) => {
                setOutcome({
                  kind: "notice",
                  text: t("agentSkills.added", { name }),
                });
                await reread();
              }}
            />
          ) : null}
        </>
      }
    >
      <OutcomeLine outcome={outcome} live />
      {libraryRead.error ? (
        <LoadFailure
          error={libraryRead.error}
          onRetry={() => void libraryRead.refetch()}
        />
      ) : null}
      {items.length === 0 ? (
        <EmptyState framed size="sm" title={t("agentSkills.empty")} />
      ) : (
        <TableContainer label={title}>
          <Table stackOnPhone={true} aria-label={title}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col" ratio={2}>
                  {t("agentSkills.skill")}
                </TableHead>
                <TableHead scope="col" ratio={1}>
                  {t("agentSkills.version")}
                </TableHead>
                <TableHead scope="col" variant="text">
                  {t("agentSkills.what")}
                </TableHead>
                <TableHead scope="col" variant="switch">
                  {t("agentSkills.use")}
                </TableHead>
                {manages ? (
                  <TableHead scope="col" variant="actions">
                    <span className="sr-only">{t("agentSkills.actions")}</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <SkillRow
                  key={`${item.scope}:${item.name}`}
                  item={item}
                  skill={library.find(({ name }) => name === item.name)}
                  manages={manages}
                  locked={fromWorkspace.has(item.name)}
                  busy={busy}
                  onChange={(next) => {
                    if (!busy) change.mutate(next);
                  }}
                  onRemove={() => remove.mutate(item.name)}
                />
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </SettingsSection>
  );
}

const AVAILABILITY = {
  hidden: { label: "agentSkills.hidden", note: "agentSkills.hiddenNote" },
  withdrawn: {
    label: "agentSkills.withdrawn",
    note: "agentSkills.withdrawnNote",
  },
} as const;

function SkillRow({
  item,
  skill,
  manages,
  locked,
  busy,
  onChange,
  onRemove,
}: {
  readonly item: AgentSkill;
  /** Its library entry, when the viewer may read the library. */
  readonly skill: Skill | undefined;
  readonly manages: boolean;
  /** The workspace names the skill, and no agent can undo that. */
  readonly locked: boolean;
  readonly busy: boolean;
  readonly onChange: (next: Change) => void;
  readonly onRemove: () => void;
}) {
  const { t } = useI18n();
  const { name, version } = item;
  const on = item.mode !== "forbidden";
  // A server from before the field says nothing: the skill is offered.
  const unavailable =
    item.availability === "hidden" || item.availability === "withdrawn"
      ? AVAILABILITY[item.availability]
      : null;
  const choosable = manages && !locked && on ? skill : undefined;
  const pickVersion = (next: string) => onChange({ name, version: next });
  const what = version?.description ?? "—";
  const note = locked
    ? t("agentSkills.locked")
    : unavailable && on
      ? t(unavailable.note)
      : null;
  return (
    <TableRow>
      <TableCell
        summary={
          <TableFacts
            facts={[
              version ? versionName(t, version) : t("agentSkills.noVersion"),
              version?.description,
            ]}
          />
        }
      >
        <span className="flex min-w-0 items-center gap-2">
          {version ? <SkillSourceIcon source={version.source} /> : null}
          <Code size="inherit" className="truncate">
            {name}
          </Code>
          {unavailable ? (
            <Badge variant="amber">{t(unavailable.label)}</Badge>
          ) : null}
          {item.scope === "workspace" ? (
            <Badge>{t("agentSkills.fromWorkspace")}</Badge>
          ) : null}
        </span>
        {note ? (
          <Text as="span" variant="meta" className="block truncate">
            {note}
          </Text>
        ) : null}
      </TableCell>
      <TableCell keepOnTablet={true}>
        <VersionChoice
          item={item}
          skill={choosable}
          busy={busy}
          onPick={pickVersion}
        />
      </TableCell>
      <TableCell variant="text">{what}</TableCell>
      <TableCell variant="switch" keepOnPhone={true}>
        <Switch
          aria-label={t("agentSkills.useOf", { name })}
          checked={on}
          disabled={!manages || locked}
          aria-disabled={busy || undefined}
          onCheckedChange={(use) => onChange({ name, use })}
        />
      </TableCell>
      {manages ? (
        <TableCell variant="actions" keepOnPhone={true}>
          {item.scope === "agent" ? (
            <SkillMenu
              item={item}
              skill={choosable}
              busy={busy}
              onPick={pickVersion}
              onRemove={onRemove}
            />
          ) : null}
        </TableCell>
      ) : null}
    </TableRow>
  );
}

function VersionChoice({
  item,
  skill,
  busy,
  onPick,
}: {
  readonly item: AgentSkill;
  /** Undefined where the version only reads. */
  readonly skill: Skill | undefined;
  readonly busy: boolean;
  readonly onPick: (version: string) => void;
}): ReactNode {
  const { t } = useI18n();
  const { version, follows } = item;
  const named = version ? versionName(t, version) : t("agentSkills.noVersion");
  const following = `${t("skills.workspace.follows")} · ${named}`;
  if (!skill) return follows ? following : named;
  const offered = attachable(skill, "required");
  return (
    <NativeSelect
      aria-label={t("agentSkills.versionOf", { name: item.name })}
      value={follows ? FOLLOW : (version?.id ?? "")}
      aria-disabled={busy || undefined}
      onChange={(event) => onPick(event.target.value)}
    >
      <NativeSelectOption value={FOLLOW}>
        {follows ? following : t("skills.workspace.follows")}
      </NativeSelectOption>
      {/* The one in use stays listed once it can no longer be picked. */}
      {version && !follows && offered.every(({ id }) => id !== version.id) ? (
        <NativeSelectOption value={version.id}>{named}</NativeSelectOption>
      ) : null}
      {offered.map((choice) => (
        <NativeSelectOption key={choice.id} value={choice.id}>
          {versionName(t, choice)}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

/**
 * What else can be done with a skill of this agent. A phone's row has no room
 * for the version's list, so it is chosen from here.
 */
function SkillMenu({
  item,
  skill,
  busy,
  onPick,
  onRemove,
}: {
  readonly item: AgentSkill;
  /** Undefined where the version only reads. */
  readonly skill: Skill | undefined;
  readonly busy: boolean;
  readonly onPick: (version: string) => void;
  readonly onRemove: () => void;
}) {
  const { t } = useI18n();
  const { name } = item;
  const onPhone = !useMediaQuery(APP_NAV_BESIDE, true);
  const [asking, setAsking] = useState(false);
  const [choosing, setChoosing] = useState(false);
  return (
    <>
      <RowMenu label={t("agentSkills.menu", { name })} disabled={busy}>
        {(close) => (
          <>
            {onPhone && skill ? (
              <RowMenuItem
                onSelect={() => {
                  close();
                  setChoosing(true);
                }}
              >
                {t("agentSkills.version")}
              </RowMenuItem>
            ) : null}
            <RowMenuItem
              tone="danger"
              onSelect={() => {
                close();
                setAsking(true);
              }}
            >
              {t("agentSkills.remove")}
            </RowMenuItem>
          </>
        )}
      </RowMenu>
      <Dialog open={choosing} onOpenChange={setChoosing}>
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{t("agentSkills.versionOf", { name })}</DialogTitle>
          </DialogHeader>
          <VersionChoice
            item={item}
            skill={skill}
            busy={busy}
            onPick={(next) => {
              setChoosing(false);
              onPick(next);
            }}
          />
          <DialogFooter closeOnly>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("common.close")}
              </Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Taking a skill off is not switching it off, so the question says which is which. */}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("agentSkills.removeTitle", { name })}
        consequence={t("agentSkills.removeConsequence")}
        confirmLabel={t("agentSkills.remove")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        onConfirm={() => {
          setAsking(false);
          onRemove();
        }}
      />
    </>
  );
}

function AddSkill({
  choices,
  attach,
  refusal,
  onOpen,
  onRefused,
  onAdded,
}: {
  readonly choices: readonly Skill[];
  readonly attach: (
    name: string,
    body: PutSkillAttachmentRequest,
  ) => Promise<SkillAttachmentResponse>;
  readonly refusal: (error: ApiError) => string;
  readonly onOpen: () => void;
  readonly onRefused: () => Promise<void>;
  readonly onAdded: (name: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [version, setVersion] = useState("");
  const add = useMutation<
    SkillAttachmentResponse,
    ApiError,
    { readonly name: string; readonly version: string }
  >({
    mutationFn: (picked) =>
      attach(picked.name, {
        version_id: picked.version,
        mode: "required",
        expected_attachment: null,
      }),
    onSuccess: (answer) => {
      setOpen(false);
      return onAdded(answer.name);
    },
    onError: onRefused,
  });
  const picked = choices.find((skill) => skill.name === name);
  const versions = picked ? attachable(picked, "required") : [];
  // A re-read may drop the picked version: what shows is what is sent.
  const chosen = versions.find(({ id }) => id === version) ?? versions[0];
  return (
    <>
      <PageHeadPart at="actions">
        <Button
          ref={opener}
          type="button"
          onClick={() => {
            onOpen();
            add.reset();
            setName("");
            setOpen(true);
          }}
        >
          <Plus aria-hidden="true" />
          {t("agentSkills.add")}
        </Button>
      </PageHeadPart>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        opener={opener.current}
        pending={add.isPending}
        title={t("agentSkills.add")}
        description={t(
          choices.length === 0
            ? "agentSkills.noneToAdd"
            : "agentSkills.addDescription",
        )}
        error={add.error ? refusal(add.error) : null}
        submitLabel={t("agentSkills.addSubmit")}
        pendingLabel={t("agentSkills.adding")}
        blocked={!chosen}
        onSubmit={() => {
          if (chosen) add.mutate({ name, version: chosen.id });
        }}
      >
        <Field>
          <FieldLabel>{t("agentSkills.skill")}</FieldLabel>
          <NativeSelect
            value={picked?.name ?? ""}
            onChange={(event) => {
              setName(event.target.value);
              setVersion("");
            }}
          >
            <NativeSelectOption value="">
              {t("agentSkills.pick")}
            </NativeSelectOption>
            {choices.map((skill) => (
              <NativeSelectOption key={skill.name} value={skill.name}>
                {skill.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel>{t("agentSkills.version")}</FieldLabel>
          <NativeSelect
            value={chosen?.id ?? ""}
            disabled={!picked}
            onChange={(event) => setVersion(event.target.value)}
          >
            {versions.map((item) => (
              <NativeSelectOption key={item.id} value={item.id}>
                {versionLabel(t, item)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        {chosen?.description ? (
          <Text variant="sub">{chosen.description}</Text>
        ) : null}
      </FormDialog>
    </>
  );
}
