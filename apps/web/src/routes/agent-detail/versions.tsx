import type { AgentDetail, AgentVersion } from "@werft-ai/contracts";

const latestVersion = (detail: AgentDetail) =>
  detail.versions.reduce<AgentVersion | undefined>(
    (latest, version) =>
      latest && latest.version_no > version.version_no ? latest : version,
    undefined,
  );

/**
 * The version new sessions run, or the newest one before any settings are
 * active. The highest version number is not the current card: a refused save
 * is a newer version that nothing runs.
 */
export function shownVersion(detail: AgentDetail) {
  return (
    detail.versions.find(
      (version) => version.id === detail.active_settings?.version_id,
    ) ?? latestVersion(detail)
  );
}

/** The version a save is waiting to put to use, or whose save was refused. */
export const draftVersion = (detail: AgentDetail) =>
  detail.versions.find((version) => version.id === detail.draft?.version_id);

/**
 * The version the next settings would take: the saved one waiting for it, or
 * before any settings are active the newest one.
 */
export const nextVersion = (detail: AgentDetail) =>
  draftVersion(detail) ??
  (detail.active_settings ? undefined : latestVersion(detail));
