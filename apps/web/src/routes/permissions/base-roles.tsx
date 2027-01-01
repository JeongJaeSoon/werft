import { Link } from "@tanstack/react-router";
import {
  Badge,
  Button,
  FieldLegend,
  FieldSet,
  ItemCount,
  SettingsSection,
  Text,
} from "@werft-ai/ui";
import type { MessageKey } from "../../i18n/i18n.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { EntryTable, EntryTitle, type Pick } from "./entry.tsx";

/** The screen each built-in role is given on. */
const PLACES = {
  general: {
    to: "/settings/workspace",
    name: "permissions.place.general",
    where: "permissions.where.general",
  },
  people: {
    to: "/members",
    name: "menu.members",
    where: "permissions.where.people",
  },
  team: {
    to: "/teams",
    name: "menu.teams",
    where: "permissions.where.team",
  },
  agent: {
    to: "/agents",
    name: "permissions.place.agent",
    where: "permissions.where.agent",
  },
} as const;

interface BaseRole {
  readonly name: MessageKey;
  readonly can: MessageKey;
  readonly place: keyof typeof PLACES;
}

/** The roles Werft comes with, which no one changes or deletes. */
const BASE_ROLES = {
  primaryOwner: {
    name: "role.primaryOwner",
    can: "permissions.can.primaryOwner",
    place: "general",
  },
  owner: {
    name: "role.owner",
    can: "permissions.can.owner",
    place: "people",
  },
  member: {
    name: "role.member",
    can: "permissions.can.member",
    place: "people",
  },
  teamManager: {
    name: "role.teamManager",
    can: "permissions.can.teamManager",
    place: "team",
  },
  teamMember: {
    name: "role.teamMember",
    can: "permissions.can.teamMember",
    place: "team",
  },
  agentManager: {
    name: "role.agentManager",
    can: "permissions.can.agentManager",
    place: "agent",
  },
  agentMember: {
    name: "role.agentMember",
    can: "permissions.can.agentMember",
    place: "agent",
  },
} as const satisfies Record<string, BaseRole>;
export type BaseRoleId = keyof typeof BASE_ROLES;

const PREFIX = "base-";
/** The built-in role a picked id names; ids of the workspace's own are UUIDs. */
export function baseRoleOf(id: string | undefined): BaseRoleId | undefined {
  const name = id?.startsWith(PREFIX) ? id.slice(PREFIX.length) : undefined;
  return (Object.keys(BASE_ROLES) as BaseRoleId[]).find((key) => key === name);
}

export function BaseRoleList({
  picked,
  onPick,
  onWhole,
}: {
  readonly picked: Pick;
  readonly onPick: (next: Pick) => void;
  readonly onWhole: () => void;
}) {
  const { t } = useI18n();
  const ids = Object.keys(BASE_ROLES) as BaseRoleId[];
  return (
    <SettingsSection
      title={t("permissions.builtIns")}
      badge={<ItemCount count={ids.length} countLabel={undefined} />}
      description={t("permissions.builtInsHint")}
      actions={
        <Button type="button" variant="outline" onClick={onWhole}>
          {t("permissions.wholeTable")}
        </Button>
      }
    >
      <EntryTable
        wrap
        label={t("permissions.builtIns")}
        heads={[
          { name: t("permissions.name"), ratio: 1 },
          { name: t("permissions.can"), ratio: 3 },
          { name: t("permissions.where"), ratio: 1 },
        ]}
        rows={ids.map((id) => {
          const { name, can, place } = BASE_ROLES[id];
          return {
            key: `${PREFIX}${id}`,
            name: t(name),
            face: <span className="font-medium">{t(name)}</span>,
            cells: [t(can).split("\n").join(", "), t(PLACES[place].name)],
          };
        })}
        picked={picked}
        onPick={onPick}
      />
    </SettingsSection>
  );
}

/** Nothing here changes anything: what the role can do, and where it is given. */
export function BaseRoleDetail({ id }: { readonly id: BaseRoleId }) {
  const { t } = useI18n();
  const { name, can, place } = BASE_ROLES[id];
  return (
    <>
      <EntryTitle>
        <span className="inline-flex flex-wrap items-center gap-2">
          {t(name)}
          <Badge variant="gray">{t("permissions.builtIn")}</Badge>
        </span>
      </EntryTitle>
      <FieldSet className="gap-2">
        <FieldLegend variant="label" className="mb-1">
          {t("permissions.can")}
        </FieldLegend>
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
          {t(can)
            .split("\n")
            .map((line) => (
              <li key={line}>{line}</li>
            ))}
        </ul>
      </FieldSet>
      <FieldSet className="gap-2">
        <FieldLegend variant="label" className="mb-1">
          {t("permissions.where")}
        </FieldLegend>
        <Text variant="sub">{t(PLACES[place].where)}</Text>
        <div>
          <Button asChild variant="outline" size="sm">
            <Link to={PLACES[place].to}>
              {t("permissions.openPlace", {
                place: t(PLACES[place].name),
              })}
            </Link>
          </Button>
        </div>
      </FieldSet>
    </>
  );
}
