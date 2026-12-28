import type {
  MemoryChannel,
  MemoryDestination,
  MemoryPlace,
} from "@werft-ai/contracts";
import type { MessageKey, Translate } from "../../i18n/i18n.tsx";
import type { Folder } from "./memory-files-data.ts";

/** What a folder is named by, whether or not the reader may open it. */
export type FolderRef = Pick<Folder, "kind" | "team" | "channel">;

export type FolderTitle = {
  readonly name: string;
  /** Which of a channel's two folders it is; empty where there is one. */
  readonly rest: string;
};

export const channelName = (t: Translate, channel: MemoryChannel) =>
  channel.name === null
    ? t("slack.privateChannel", { id: channel.channel_id })
    : `#${channel.name}`;

export const sameChannel = (a: MemoryChannel | null, b: MemoryChannel | null) =>
  a !== null &&
  b !== null &&
  a.slack_team_id === b.slack_team_id &&
  a.channel_id === b.channel_id;

export const isChannelFolder = ({ kind }: FolderRef) =>
  kind === "channel" || kind === "shared_channel";

/** Of a channel with two folders, or with the one that is not used now. */
const oneOfTwo = (folder: FolderRef, folders: readonly Folder[]) =>
  isChannelFolder(folder) &&
  folders.some(
    (one) =>
      sameChannel(one.channel, folder.channel) &&
      (one.kind !== folder.kind || one.in_use === false),
  );

export function folderTitle(
  t: Translate,
  folder: FolderRef,
  folders: readonly Folder[],
): FolderTitle {
  if (folder.channel !== null) {
    return {
      name: channelName(t, folder.channel),
      rest: oneOfTwo(folder, folders)
        ? t(
            folder.kind === "channel"
              ? "agent.memory.files.folder.internal"
              : "agent.memory.files.folder.external",
          )
        : "",
    };
  }
  return {
    name:
      folder.kind === "team"
        ? (folder.team?.name ?? "")
        : t(
            folder.kind === "person"
              ? "agent.memory.files.folder.person"
              : "agent.memory.files.folder.everyone",
          ),
    rest: "",
  };
}

export const folderText = (
  t: Translate,
  folder: FolderRef,
  folders: readonly Folder[],
) => {
  const { name, rest } = folderTitle(t, folder, folders);
  return name + rest;
};

/** A destination named as the folder it is. */
export const destinationRef = (to: MemoryDestination): FolderRef => ({
  kind: to.kind,
  team: to.kind === "team" ? { id: to.team_id, name: to.team_name } : null,
  channel:
    to.kind === "channel" || to.kind === "shared_channel" ? to.channel : null,
});

export const sameFolder = (a: FolderRef, b: FolderRef) =>
  a.kind === b.kind &&
  a.team?.id === b.team?.id &&
  (a.channel === null || sameChannel(a.channel, b.channel));

/** Used in no answer now: a team before this one's, or a channel's other one. */
export const isAtRest = (folder: Folder, teamId: string | null) =>
  folder.in_use === false ||
  (folder.kind === "team" && folder.team?.id !== teamId);

/** Who may be answered with it, in a few words under its name. */
export function folderSub(
  t: Translate,
  folder: Folder,
  teamId: string | null,
): string {
  switch (folder.kind) {
    case "everyone":
      return t("agent.memory.files.folder.everyoneSub");
    case "person":
      return t("agent.memory.files.folder.personSub");
    case "team":
      return t(
        isAtRest(folder, teamId)
          ? "agent.memory.files.folder.formerTeamSub"
          : "agent.memory.files.folder.teamSub",
      );
    case "channel":
      return folder.in_use === false
        ? t("agent.memory.files.folder.internalRest")
        : folder.people_count === null
          ? t("agent.memory.files.folder.channelSubUnknown")
          : t("agent.memory.files.folder.channelSub", {
              count: folder.people_count,
            });
    case "shared_channel":
      return t(
        folder.in_use === false
          ? "agent.memory.files.folder.externalRest"
          : "agent.memory.files.folder.sharedSub",
      );
  }
}

/** When it is used, as one sentence. */
export function folderLine(
  t: Translate,
  folder: FolderRef,
  folders: readonly Folder[],
  teamId: string | null,
): string {
  if (folder.channel !== null) {
    const two = oneOfTwo(folder, folders);
    return t(
      folder.kind === "channel"
        ? two
          ? "agent.memory.files.folder.internalLine"
          : "agent.memory.files.folder.channelLine"
        : two
          ? "agent.memory.files.folder.externalLine"
          : "agent.memory.files.folder.sharedLine",
      { channel: channelName(t, folder.channel) },
    );
  }
  if (folder.kind === "team") {
    return folder.team?.id === teamId
      ? t("agent.memory.files.folder.teamLine", { team: folder.team.name })
      : t("agent.memory.files.folder.formerTeamLine");
  }
  return t(
    folder.kind === "person"
      ? "agent.memory.files.folder.personLine"
      : "agent.memory.files.folder.everyoneLine",
  );
}

/** Who may and who may not be answered with what is in a folder. */
export function hearersOf(
  t: Translate,
  folder: Folder,
  folders: readonly Folder[],
  teamId: string | null,
): { readonly yes: readonly string[]; readonly no: readonly string[] } {
  const words = (...keys: MessageKey[]) => keys.map((key) => t(key));
  switch (folder.kind) {
    case "everyone":
      return {
        yes: words("agent.memory.files.hears.members"),
        no: words("agent.memory.files.hears.outside"),
      };
    case "person":
      return { yes: words("agent.memory.files.folder.personSub"), no: [] };
    case "team":
      return isAtRest(folder, teamId)
        ? { yes: [], no: words("agent.memory.files.hearersNone") }
        : {
            yes: [
              t("agent.memory.files.hears.team", {
                team: folder.team?.name ?? "",
              }),
              ...words("agent.memory.files.hears.admins"),
            ],
            no: words(
              "agent.memory.files.hears.otherTeams",
              "agent.memory.files.hears.outside",
            ),
          };
    case "channel":
      return oneOfTwo(folder, folders)
        ? {
            yes: words("agent.memory.files.hears.channelMembers"),
            no: words(
              "agent.memory.files.hears.outside",
              "agent.memory.files.hears.notChannelAdmins",
            ),
          }
        : {
            yes: words("agent.memory.files.hears.channel"),
            no: words("agent.memory.files.hears.notChannelAdmins"),
          };
    case "shared_channel":
      return {
        yes: words(
          "agent.memory.files.hears.channelMembers",
          ...(folder.in_use === false
            ? []
            : (["agent.memory.files.hears.outside"] as const)),
        ),
        no: words("agent.memory.files.hears.notChannel"),
      };
  }
}

type PlaceKind = MemoryPlace["kind"];

/**
 * The places the agent answers in and the kinds of folder each reads, as the
 * server decides it; a channel reads its own folder and no other channel's.
 */
export const READ_IN = [
  ["workspace", ["everyone"]],
  ["managing_team", ["everyone", "team"]],
  ["person", ["everyone", "team", "person"]],
  ["channel", ["everyone", "channel"]],
  ["shared_channel", ["shared_channel"]],
] as const satisfies readonly (readonly [
  Exclude<PlaceKind, "unknown">,
  readonly Folder["kind"][],
])[];

/** Whether `folder` is one of those of its kind that `place` means. */
const meant = (folder: Folder, place: MemoryPlace, teamId: string | null) =>
  !isAtRest(folder, teamId) &&
  (!isChannelFolder(folder) || sameChannel(folder.channel, place.channel));

export const readIn = (
  folder: Folder,
  place: MemoryPlace,
  teamId: string | null,
) => place.reads.includes(folder.kind) && meant(folder, place, teamId);

export const writtenIn = (
  folder: Folder,
  place: MemoryPlace,
  teamId: string | null,
) => place.writes === folder.kind && meant(folder, place, teamId);

export const placeName = (t: Translate, { kind, channel }: MemoryPlace) =>
  channel === null
    ? t(`agent.memory.files.place.${kind}`)
    : channelName(t, channel);

export const placeSub = (t: Translate, { kind, channel }: MemoryPlace) =>
  channel === null &&
  (kind === "workspace" || kind === "managing_team" || kind === "person")
    ? t(`agent.memory.files.place.${kind}Sub`)
    : t(`agent.memory.files.place.${kind}`);

/** The same place again after the list is read again. */
export const placeKey = ({ kind, channel }: MemoryPlace) =>
  channel === null ? kind : `${channel.slack_team_id}/${channel.channel_id}`;
