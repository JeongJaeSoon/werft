import { type components, isApiError } from "@werft-ai/client";
import {
  Field,
  FieldLabel,
  NativeSelect,
  NativeSelectOption,
} from "@werft-ai/ui";
import { useId } from "react";
import { worthAsking } from "../api/retry.ts";
import { type GoTo, ListPagination } from "../components/list-pages.tsx";
import { reasonCode } from "../components/refusal.ts";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";

type AgentPage = components["schemas"]["ListAgentGitHubRepositoriesResponse"];
export type InstalledRepository = AgentPage["repositories"][number];

const UNAVAILABLE: Record<string, MessageKey> = {
  no_author_app: "github.repo.pickNoApp",
  no_installation: "github.repo.pickNoInstallation",
  github_unavailable: "error.GITHUB_UNAVAILABLE",
  github_app_auth_failed: "error.GITHUB_UNAVAILABLE",
  installation_suspended: "error.INSTALLATION_SUSPENDED",
};

/** For a reader who cannot fix the connection: why, and to ask an admin. */
const UNAVAILABLE_ASK: Record<string, MessageKey> = {
  no_author_app: "agentGitHub.unavailable.noApp",
  no_installation: "agentGitHub.unavailable.noInstallation",
  github_unavailable: "agentGitHub.unavailable.github",
  github_app_auth_failed: "agentGitHub.unavailable.github",
  installation_suspended: "agentGitHub.unavailable.suspended",
};

/** A picked installation GitHub no longer has, or has suspended. */
export const installationUnusable = (error: unknown) =>
  isApiError(error) &&
  (error.code === "INSTALLATION_SUSPENDED" ||
    (error.code === "NOT_FOUND" &&
      reasonCode(error) === "installation_not_found"));

export const retryUnlessUnusable = (failures: number, error: unknown) =>
  !installationUnusable(error) && worthAsking(failures, error);

export function installedUnavailableKey(
  unavailable: string | null,
  admin: boolean,
): MessageKey | null {
  if (unavailable === null) return null;
  const words = admin ? UNAVAILABLE : UNAVAILABLE_ASK;
  return words[unavailable] ?? words.no_installation ?? null;
}

export function InstallationSelect({
  page,
  onInstallation,
}: {
  readonly page: Pick<AgentPage, "installations" | "installation_id">;
  readonly onInstallation: (installationId: number) => void;
}) {
  const { t } = useI18n();
  const selectId = useId();
  if (page.installations.length <= (page.installation_id === null ? 0 : 1)) {
    return null;
  }
  return (
    <Field>
      <FieldLabel htmlFor={selectId}>
        {t("github.repo.installation")}
      </FieldLabel>
      <NativeSelect
        id={selectId}
        size="sm"
        value={String(page.installation_id ?? "")}
        onChange={(event) => onInstallation(Number(event.target.value))}
      >
        {page.installation_id === null ? (
          <NativeSelectOption value="" disabled>
            {t("github.repo.installationChoose")}
          </NativeSelectOption>
        ) : null}
        {page.installations.map((installation) => (
          <NativeSelectOption
            key={installation.id}
            value={String(installation.id)}
          >
            {installation.role === "reviewer"
              ? t("github.repo.installationReviewer", {
                  account: installation.account,
                })
              : installation.account}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  );
}

/**
 * The page holding row `from`. GitHub's pages all start a page's length
 * apart, so in a window made taller or shorter the row is on the page shown
 * rather than its first.
 */
export const pageHolding = (from: number, perPage: number): number =>
  Math.floor((from - 1) / perPage) + 1;

/** The way on from one of GitHub's pages. */
export function InstalledPageNav({
  page,
  busy,
  goTo,
}: {
  readonly page: Pick<AgentPage, "page" | "per_page" | "total_count"> & {
    readonly repositories: readonly unknown[];
  };
  readonly busy: boolean;
  readonly goTo: GoTo;
}) {
  return (
    <ListPagination
      list={{
        items: page.repositories,
        start: (page.page - 1) * page.per_page + 1,
        total: page.total_count,
        hasNext: page.page * page.per_page < page.total_count,
        perPage: page.per_page,
        busy,
        goTo,
      }}
    />
  );
}
