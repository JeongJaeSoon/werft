import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  RegisterSkillResponse,
  Skill,
  SkillList,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Button,
  Code,
  EmptyState,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  Page,
  RowMenu,
  RowMenuItem,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { refusalText, useHasPermission } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { useScreenWrite } from "../components/screen-write.ts";
import { SKILL_SOURCE_LABEL } from "../components/skill-source.tsx";
import { AgentNames } from "../components/using-agents.tsx";
import { type Translate, useI18n } from "../i18n/i18n.tsx";
import { FormDialog } from "./settings-entries.tsx";
import {
  AddSkillRepository,
  SkillRepositoriesScreen,
  SkillsTabs,
} from "./settings-skill-repositories.tsx";
import {
  findingText,
  gateFindingsOf,
  isGateIssue,
  issuesOf,
  placeholderHelp,
} from "./skill-repositories-data.ts";
import {
  givenToAll,
  MODE_LABEL,
  skillRefusalKey,
  skillsKey,
  skillsQuery,
  versionLabel,
} from "./skills-data.ts";

// The upload route's cap (SKILL_UPLOAD_BODY_MAX_BYTES); the server refuses
// past it anyway, this only says so before the files are sent.
const UPLOAD_MAX_BYTES = 128 * 1024;
// contracts' SKILL_UPLOAD_FILES_MAX; apps/web takes only types from there.
const UPLOAD_FILES_MAX = 255;

type UploadFile = {
  path: string;
  content_base64: string;
  executable?: true;
};
type UploadBody = { name: string; files: UploadFile[] };

export function SkillsScreen() {
  const { tab } = useSearch({ from: "/authed/settings/workspace/skills" });
  const shown = tab ?? "library";
  const before = useRef(shown);
  useEffect(() => {
    if (before.current === shown) return;
    before.current = shown;
    // Each view draws its own tabs, so the tab pressed went with the view it
    // left; the path is the same, so the page does not move the focus.
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body && focused.isConnected)
      return;
    document
      .querySelector<HTMLElement>(`[data-skills-tab="${shown}"]`)
      ?.focus();
  }, [shown]);
  return shown === "repositories" ? <SkillRepositoriesScreen /> : <Library />;
}

function Library() {
  const { t } = useI18n();
  const { client } = useWerft();
  const manages = useHasPermission("workspace.manage");
  const skills = useQuery(skillsQuery(client));
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [adding, setAdding] = useState<"upload" | "repository" | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);

  return (
    <Page
      title={t("menu.skills")}
      description={t("skills.description")}
      actions={
        manages ? (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={(event) => {
                setOutcome(null);
                setOpener(event.currentTarget);
                setAdding("upload");
              }}
            >
              {t("skills.upload")}
            </Button>
            <Button
              type="button"
              onClick={(event) => {
                setOutcome(null);
                setOpener(event.currentTarget);
                setAdding("repository");
              }}
            >
              <Plus aria-hidden="true" />
              {t("skills.addGitHub")}
            </Button>
          </div>
        ) : undefined
      }
      phoneActions={
        manages ? (
          <RowMenu
            label={t("agentSkills.add")}
            trigger={{ children: <Plus aria-hidden="true" /> }}
          >
            {(close) => {
              const add = (from: "repository" | "upload") => () => {
                setOutcome(null);
                setOpener(close());
                setAdding(from);
              };
              return (
                <>
                  <RowMenuItem onSelect={add("repository")}>
                    {t("skills.addGitHub")}
                  </RowMenuItem>
                  <RowMenuItem onSelect={add("upload")}>
                    {t("skills.upload")}
                  </RowMenuItem>
                </>
              );
            }}
          </RowMenu>
        ) : null
      }
    >
      {/* The repositories are the managers' alone; a member has one view. */}
      {manages ? <SkillsTabs current="library" /> : null}
      <div className="flex flex-col gap-[var(--werft-space-block)]">
        <OutcomeLine outcome={outcome} live />
        {manages ? null : <Text variant="sub">{t("skills.readOnly")}</Text>}
        <SkillTable skills={skills} />
      </div>
      <UploadSkill
        open={adding === "upload"}
        opener={opener}
        onOpenChange={(open) => setAdding(open ? "upload" : null)}
        onOutcome={setOutcome}
      />
      {/* A skill from GitHub comes only from a skill repository: the same
          dialog as the repositories tab, which opens the repository added. */}
      <AddSkillRepository
        open={adding === "repository"}
        opener={opener}
        onOpenChange={(open) => setAdding(open ? "repository" : null)}
      />
    </Page>
  );
}

function SkillTable({
  skills,
}: {
  readonly skills: UseQueryResult<SkillList>;
}) {
  const { t } = useI18n();
  if (skills.isPending)
    return <Skeleton width="60%" label={t("status.loading.title")} />;
  if (skills.isError)
    return (
      <LoadFailure error={skills.error} onRetry={() => void skills.refetch()} />
    );
  if (skills.data.items.length === 0)
    return <EmptyState framed title={t("skills.empty")} />;
  return (
    <TableContainer label={t("menu.skills")}>
      <Table aria-label={t("menu.skills")} stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={2}>
              {t("skills.column.name")}
            </TableHead>
            <TableHead scope="col" ratio={1.1}>
              {t("skills.column.latest")}
            </TableHead>
            <TableHead scope="col" ratio={1.1}>
              {t("usingAgents.title")}
            </TableHead>
            <TableHead scope="col" ratio={0.7} variant="nowrap">
              {t("skills.column.pending")}
            </TableHead>
            <TableHead scope="col" ratio={0.7}>
              {t("skills.column.workspace")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {skills.data.items.map((skill) => (
            <SkillRow key={skill.name} skill={skill} />
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function SkillRow({ skill }: { readonly skill: Skill }) {
  const { t } = useI18n();
  const latest = skill.versions.at(-1);
  const latestText = latest ? versionLabel(t, latest) : null;
  const usedBy = givenToAll(skill) ? (
    t("usingAgents.all")
  ) : (
    <AgentNames agents={skill.agents} />
  );
  const mode = skill.workspace_attachment
    ? t(MODE_LABEL[skill.workspace_attachment.mode])
    : null;
  const waits = skill.pending_count > 0;
  return (
    <TableRow>
      <TableCell
        className="whitespace-normal py-2"
        summary={
          <TableFacts
            facts={[
              latestText,
              givenToAll(skill) || skill.agents?.length ? usedBy : null,
              mode ? `${t("skills.column.workspace")} ${mode}` : null,
            ]}
          />
        }
      >
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <TextLink asChild variant="table" className="text-foreground">
            <Link
              to="/settings/workspace/skills/$name"
              params={{ name: skill.name }}
              className="wrap-anywhere"
            >
              {skill.name}
            </Link>
          </TextLink>
          <Text as="span" variant="meta" className="wrap-anywhere">
            {skill.git?.repository ?? t(SKILL_SOURCE_LABEL[skill.source])}
          </Text>
        </span>
      </TableCell>
      <TableCell className="whitespace-normal">
        {latestText ? (
          <Code className="wrap-anywhere">{latestText}</Code>
        ) : null}
      </TableCell>
      <TableCell className="whitespace-normal">{usedBy}</TableCell>
      <TableCell variant="nowrap" keepOnPhone={waits}>
        {waits ? (
          <Badge variant="amber">
            <span className="hidden as-rows:inline">
              {t("skills.column.pending")}
            </span>
            {t("skills.pendingCount", { count: skill.pending_count })}
          </Badge>
        ) : (
          "—"
        )}
      </TableCell>
      <TableCell>{mode ?? "—"}</TableCell>
    </TableRow>
  );
}

/** A write on the skill list: refusals in the screen's words, the list re-read. */
export function useSkillWrite<V, A>(
  write: (variables: V) => Promise<A>,
  handlers: {
    readonly onDone: (answer: A, variables: V) => void;
    readonly onRefused: (text: string, error: ApiError) => void;
  },
) {
  return useScreenWrite(
    (_client, variables: V) => write(variables),
    {
      refusal: skillRefusalText,
      reread: (client) => [skillsKey(client)],
      after: "settled",
    },
    handlers,
  );
}

export function skillRefusalText(
  t: Translate,
  error: ApiError,
  role: string | undefined,
): string {
  const known = skillRefusalKey(error);
  if (!known) return refusalText(t, error, "workspace.manage", role);
  // `skill_invalid` names each file and check that failed.
  const issues = issuesOf(error);
  if (issues.length === 0) return t(known);
  // A rule of the gate is worded as a repository's blocked check words it:
  // the rule, then its files. The server's sentence is English and the same
  // for every rule.
  const listed = issues.slice(0, ISSUES_SHOWN);
  const findings = gateFindingsOf(listed);
  const shown = [
    ...findings.map((finding) => findingText(t, finding)),
    ...listed
      .filter((issue) => !isGateIssue(issue))
      .map((issue) => `${issue.path || issue.code}: ${issue.message}`),
  ].join(" · ");
  const more = issues.length - ISSUES_SHOWN;
  return [
    t(known),
    shown,
    more > 0 ? t("skills.refused.moreIssues", { count: more }) : "",
    ...placeholderHelp(t, findings),
  ]
    .filter((part) => part !== "")
    .join(" ");
}

const ISSUES_SHOWN = 5;

function registeredText(t: Translate, answer: RegisterSkillResponse): string {
  const vars = {
    name: answer.version.name,
    version: answer.version.version ?? "",
  };
  if (answer.outcome === "already_registered")
    return t("skills.alreadyRegistered", vars);
  return t("skills.uploaded", vars);
}

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  // In slices: one call with every byte can pass the engine's argument limit.
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}

/** The picked directory's files, their paths without the directory's own name. */
/**
 * What is refused before any file is read, so a huge directory is not held in
 * memory first. base64 makes every byte 4/3, so files past 3/4 of the limit
 * cannot fit however they encode; the exact body is measured after reading.
 */
export function refusedBeforeReading(
  files: readonly File[],
): "tooMany" | "tooLarge" | null {
  if (files.length > UPLOAD_FILES_MAX) return "tooMany";
  const raw = files.reduce((sum, file) => sum + file.size, 0);
  return raw > (UPLOAD_MAX_BYTES * 3) / 4 ? "tooLarge" : null;
}

export async function uploadFilesOf(
  files: readonly File[],
): Promise<UploadFile[]> {
  return Promise.all(
    files.map(async (file) => {
      const relative = file.webkitRelativePath || file.name;
      const path = relative.includes("/")
        ? relative.slice(relative.indexOf("/") + 1)
        : relative;
      const bytes = new Uint8Array(await file.arrayBuffer());
      // A browser cannot read a file's mode; a `#!` first line is taken as
      // meant to run, and the review screen shows the bit to the approver.
      const shebang = bytes[0] === 0x23 && bytes[1] === 0x21;
      return {
        path,
        content_base64: base64Of(bytes),
        ...(shebang ? { executable: true } : {}),
      };
    }),
  );
}

/** Found out while the files were read, before anything was sent. */
const NOT_SENT = [
  "skills.uploadDialog.readFailed",
  "skills.uploadDialog.tooLarge",
] as const;
const notSent = (why: (typeof NOT_SENT)[number]) => new Error(why);

function UploadSkill({
  open,
  opener,
  onOpenChange,
  onOutcome,
}: {
  readonly open: boolean;
  readonly opener: HTMLElement | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onOutcome: (outcome: Outcome) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const [error, setError] = useState<string | null>(null);
  // Reading the files is part of the write: the dialog stays busy through
  // both, and why either failed stands by the button that began them.
  const upload = useSkillWrite(
    async ({ name, picked }: { name: string; picked: readonly File[] }) => {
      const files = await uploadFilesOf(picked).catch(() => {
        throw notSent("skills.uploadDialog.readFailed");
      });
      const body: UploadBody = { name, files };
      // The limit is on the request's bytes; a non-ASCII path is more bytes
      // than characters.
      const bytes = new TextEncoder().encode(JSON.stringify(body)).length;
      if (bytes > UPLOAD_MAX_BYTES)
        throw notSent("skills.uploadDialog.tooLarge");
      return unwrap(
        client.POST("/v1/workspace/skills", { body }),
      ) as Promise<RegisterSkillResponse>;
    },
    {
      onDone: (answer) => {
        onOpenChange(false);
        onOutcome({ kind: "notice", text: registeredText(t, answer) });
      },
      onRefused: (text, error: Error) => {
        const why = NOT_SENT.find((one) => one === error.message);
        setError(why ? t(why) : text);
      },
    },
  );
  return (
    <FormDialog
      open={open}
      opener={opener}
      onOpenChange={(next) => {
        setError(null);
        onOpenChange(next);
      }}
      pending={upload.isPending}
      title={t("skills.uploadDialog.title")}
      description={t("skills.uploadDialog.description")}
      error={error}
      submitLabel={t("skills.uploadDialog.submit")}
      pendingLabel={t("skills.uploadDialog.pending")}
      onSubmit={(form) => {
        setError(null);
        const picked = form.getAll("files").filter(
          // An empty picker sends one nameless File; an empty file keeps
          // its name and belongs to the skill.
          (item): item is File => item instanceof File && item.name !== "",
        );
        if (picked.length === 0) {
          setError(t("skills.uploadDialog.noFiles"));
          return;
        }
        const early = refusedBeforeReading(picked);
        if (early !== null) {
          setError(
            early === "tooMany"
              ? t("skills.uploadDialog.tooMany", { max: UPLOAD_FILES_MAX })
              : t("skills.uploadDialog.tooLarge"),
          );
          return;
        }
        upload.mutate({ name: String(form.get("name")).trim(), picked });
      }}
    >
      <Field>
        <FieldLabel>{t("skills.uploadDialog.name")}</FieldLabel>
        <Input
          name="name"
          required
          maxLength={64}
          pattern="[a-z0-9][a-z0-9\-]{0,63}"
          // The browser says it with what it asks for on a name it refuses.
          title={t("skills.uploadDialog.nameHint")}
          autoComplete="off"
          spellCheck={false}
        />
        <FieldDescription>{t("skills.uploadDialog.nameHint")}</FieldDescription>
      </Field>
      <Field>
        <FieldLabel>{t("skills.uploadDialog.files")}</FieldLabel>
        <Input
          name="files"
          type="file"
          required
          multiple
          // React does not type the directory picker's attribute.
          {...{ webkitdirectory: "" }}
        />
        <FieldDescription>
          {t("skills.uploadDialog.filesHint")}
        </FieldDescription>
      </Field>
    </FormDialog>
  );
}
