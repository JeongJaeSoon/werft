import { useNavigate } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type { Skill, SkillVersion } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  ConfirmDialog,
  DisabledReason,
  RefusalNote,
  RowMenu,
  RowMenuItem,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { useNotify } from "../components/toast.tsx";
import { type Translate, useI18n } from "../i18n/i18n.tsx";
import { useSkillWrite } from "./settings-skills.tsx";
import { givenToAll } from "./skills-data.ts";

const KINDS = {
  revert: {
    title: "skills.change.revertTitle",
    confirm: "skills.change.revertConfirm",
    done: "skills.change.reverted",
  },
  forward: {
    title: "skills.change.forwardTitle",
    confirm: "skills.change.forwardConfirm",
    done: "skills.change.forwarded",
  },
  retire: {
    title: "skills.change.retireTitle",
    confirm: "skills.change.retire",
    done: "skills.change.retired",
  },
} as const;

type Change = {
  kind: keyof typeof KINDS;
  version: SkillVersion;
  /** The current version as the dialog opened on it. */
  from: string;
};

const numberOf = (version: SkillVersion | undefined) => version?.version ?? 0;

const usable = (version: SkillVersion) =>
  version.review === "approved" &&
  version.archived_at === null &&
  version.version !== null;

/** Whose next turn takes the new version, and whose keeps the one it names. */
function reachText(
  t: Translate,
  locale: string,
  skill: Skill,
): { reached: string; kept: string | null } {
  const list = (names: readonly string[]) =>
    new Intl.ListFormat(locale).format(names);
  const agents = skill.agents ?? [];
  const pinned = agents.filter((agent) => agent.pinned_version_id);
  const following = agents.filter((agent) => !agent.pinned_version_id);
  const versionOf = (id: string | null | undefined) =>
    numberOf(skill.versions.find((version) => version.id === id));
  const workspace = skill.workspace_attachment;
  if (givenToAll(skill) && workspace?.follows)
    return { reached: t("skills.change.agentsAll"), kept: null };
  return {
    reached:
      following.length === 0
        ? t("skills.change.agentsNone")
        : t("skills.change.agents", {
            count: following.length,
            names: list(following.map((agent) => agent.name)),
          }),
    kept: givenToAll(skill)
      ? t("skills.change.pinnedAll", {
          version: versionOf(workspace?.version_id),
        })
      : pinned.length === 0
        ? null
        : t("skills.change.pinned", {
            names: list(
              pinned.map(
                (agent) =>
                  `${agent.name} (v${versionOf(agent.pinned_version_id)})`,
              ),
            ),
          }),
  };
}

/** Going to another version of a skill, and retiring one. */
export function useSkillVersionChange(skill: Skill) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate();
  const notify = useNotify();
  const [change, setChange] = useState<Change | null>(null);
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const current = skill.versions.find((version) => version.current);
  const previous = skill.versions
    .filter(
      (version) => usable(version) && numberOf(version) < numberOf(current),
    )
    .at(-1);

  const write = useSkillWrite(
    async ({ kind, version, from }: Change): Promise<void> => {
      if (kind === "retire") {
        await unwrap(
          client.POST("/v1/workspace/skills/versions/{id}/archive", {
            params: { path: { id: version.id } },
          }),
        );
        return;
      }
      await unwrap(
        client.POST("/v1/workspace/skills/{name}/revert", {
          params: { path: { name: skill.name } },
          body: {
            version_id: version.id,
            expected_version_id: from,
          },
        }),
      );
    },
    {
      onDone: (_answer, { kind, version }) => {
        setOpen(false);
        notify(t(KINDS[kind].done, { version: numberOf(version) }));
      },
      onRefused: (text, error) => {
        const sessions = (error.details as { sessions?: unknown } | null)
          ?.sessions;
        setRefused(
          typeof sessions === "number"
            ? t("skills.change.inUse", { count: sessions })
            : text,
        );
      },
    },
  );

  const ask = (next: Omit<Change, "from">) => {
    setRefused(null);
    setChange({ ...next, from: current?.id ?? "" });
    setOpen(true);
  };

  /** Why a version cannot be retired now; undefined when it can. */
  const kept = (version: SkillVersion): string | undefined => {
    if (version.current)
      return t(
        skill.git
          ? "skills.change.revertRepository"
          : previous
            ? "skills.change.retireCurrent"
            : "skills.change.retireOnly",
      );
    if (skill.workspace_attachment?.version_id === version.id)
      return t("skills.change.retirePinnedAll");
    const pinned = (skill.agents ?? []).filter(
      (agent) => agent.pinned_version_id === version.id,
    );
    return pinned.length === 0
      ? undefined
      : t("skills.change.retirePinned", {
          names: new Intl.ListFormat(locale).format(
            pinned.map((agent) => agent.name),
          ),
        });
  };

  const reach = reachText(t, locale, skill);
  const words = change ? KINDS[change.kind] : null;
  const version = numberOf(change?.version);
  return {
    button: (
      <DisabledReason
        mode="control"
        reason={
          skill.git
            ? t("skills.change.revertRepository")
            : previous
              ? undefined
              : t("skills.change.revertNone")
        }
      >
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-haspopup="dialog"
          onClick={() => previous && ask({ kind: "revert", version: previous })}
        >
          {previous && !skill.git
            ? t("skills.change.revert", { version: numberOf(previous) })
            : t("skills.change.revertAny")}
        </Button>
      </DisabledReason>
    ),
    menu: (row: SkillVersion, label: string) => (
      <RowMenu label={t("skills.change.menu", { version: label })}>
        {(close) => (
          <>
            <RowMenuItem
              onSelect={() => {
                close();
                void navigate({
                  to: "/settings/workspace/skills/$name/versions/$versionId",
                  params: { name: skill.name, versionId: row.id },
                });
              }}
            >
              {t("skills.versions.files")}
            </RowMenuItem>
            {!skill.git &&
            current &&
            usable(row) &&
            numberOf(row) > numberOf(current) ? (
              <RowMenuItem
                onSelect={() => {
                  close()?.focus();
                  ask({ kind: "forward", version: row });
                }}
              >
                {t("skills.change.forward")}
              </RowMenuItem>
            ) : null}
            {row.archived_at === null ? (
              <RowMenuItem
                reason={kept(row)}
                onSelect={() => {
                  close()?.focus();
                  ask({ kind: "retire", version: row });
                }}
              >
                {t("skills.change.retire")}
              </RowMenuItem>
            ) : null}
          </>
        )}
      </RowMenu>
    ),
    dialog: (
      <ConfirmDialog
        role="alertdialog"
        tone={change?.kind === "retire" ? "danger" : "default"}
        open={open}
        onOpenChange={setOpen}
        title={words ? t(words.title, { version }) : ""}
        consequence={
          change?.kind === "retire"
            ? t("skills.change.retireConsequence")
            : reach.reached
        }
        confirmLabel={words ? t(words.confirm) : ""}
        cancelLabel={t("common.cancel")}
        busy={write.isPending}
        busyLabel={t("settings.saving")}
        onConfirm={() => {
          setRefused(null);
          if (change) write.mutate(change);
        }}
      >
        {change && change.kind !== "retire" && reach.kept ? (
          <Text variant="sub">{reach.kept}</Text>
        ) : null}
        <RefusalNote>{refused}</RefusalNote>
      </ConfirmDialog>
    ),
  };
}
