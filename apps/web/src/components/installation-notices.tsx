import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { ApiError, unwrap } from "@werft-ai/client";
import type {
  AuthMeResponse,
  InstallationStatus,
  LostCheckpointNotices,
} from "@werft-ai/contracts";
import { meQuery, scopedKey } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { Alert, Button, Link, Text } from "@werft-ai/ui";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { docsSiteUrl } from "../docs-site.ts";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import { FormError } from "./auth-page.tsx";

// Another admin may close it, and a restart may add to it.
const NOTICES_REFETCH_MS = 60_000;

/**
 * How often an open console asks again whether the disk quota is off: a
 * failed ask during an API restart keeps the polling, a server from before
 * the route ends it.
 */
export function installationStatusRefetchMs(error: unknown): number | false {
  return error instanceof ApiError && error.code === "NOT_FOUND"
    ? false
    : NOTICES_REFETCH_MS;
}

/** What one close takes (closeLostCheckpointNoticesRequestSchema). */
const CLOSE_BATCH = 100;

const dateAndTime = (locale: string, at: string) =>
  new Intl.DateTimeFormat(locale, {
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));

/** What a page that fills the screen's height subtracts (tokens.css). */
const NOTICE_HEIGHT = "--werft-shell-notice-h";

/** What the server tells the people who run the installation (admins) of it. */
export function useInstallationStatusRead() {
  const { client } = useWerft();
  const manages = useHasPermission("workspace.manage");
  return useQuery({
    queryKey: scopedKey(client, "installation-status"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/installation-status"),
      ) as Promise<InstallationStatus>,
    enabled: manages,
    // Fixed for the life of an API process, but a restart can change it under
    // an open console.
    retry: false,
    refetchInterval: (query) => installationStatusRefetchMs(query.state.error),
  });
}

function useInstallationStatus(): InstallationStatus | undefined {
  const status = useInstallationStatusRead();
  return useHasPermission("workspace.manage") ? status.data : undefined;
}

const KEY_SERVICE_TEXT = {
  no_answer: "settings.keyService.noAnswer",
  no_credentials: "settings.keyService.noCredentials",
  key_disabled: "settings.keyService.keyDisabled",
  key_missing: "settings.keyService.keyMissing",
  no_permission: "settings.keyService.noPermission",
  refused: "settings.keyService.refused",
} as const;

/**
 * Why stored credentials do not open now, noted where the connections that
 * need them are.
 */
export function KeyServiceNotice() {
  const { t, locale } = useI18n();
  const trouble = useInstallationStatus()?.key_service_trouble;
  if (trouble === undefined) return null;
  const { reason, since } = trouble;
  const passes = reason === "no_answer" || reason === "no_credentials";
  return (
    <Alert variant="amber" role="status" data-slot="key-service-trouble">
      <Text className="text-foreground">
        {t(KEY_SERVICE_TEXT[reason], { when: dateAndTime(locale, since) })}{" "}
        {t(passes ? "settings.keyService.kept" : "settings.keyService.stopped")}
      </Text>
    </Alert>
  );
}

/**
 * Worker workspaces without a disk quota, noted on the session rules screen
 * for as long as the installation runs that way.
 */
export function DiskQuotaNotice() {
  const { t, locale } = useI18n();
  const status = useInstallationStatus();
  if (status?.no_disk_quota !== true) return null;
  return (
    <Alert variant="amber" data-slot="no-disk-quota">
      <Text className="text-foreground">
        {status.profile === "test"
          ? t("limits.noDiskQuota.test")
          : t("limits.noDiskQuota")}{" "}
        <Link
          underline="always"
          href={`${docsSiteUrl(locale)}run-server/self-hosting/prepare-xfs/`}
          target="_blank"
          newTabLabel={t("shell.docsNewTab")}
        >
          {t("limits.noDiskQuota.guide")}
        </Link>
      </Text>
    </Alert>
  );
}

/**
 * What closes a notice about the person, dated by the server, or undefined
 * while there is none to show. Closing is kept in this browser for that date:
 * the same thing happening later shows again.
 */
function useDatedNotice(
  storedAs: string,
  since: string | undefined,
): (() => void) | undefined {
  const [closed, setClosed] = useState(() => {
    try {
      return globalThis.localStorage?.getItem(storedAs);
    } catch {
      return null;
    }
  });
  if (since === undefined || closed === since) return undefined;
  return () => {
    setClosed(since);
    try {
      globalThis.localStorage?.setItem(storedAs, since);
    } catch {
      // Storage off: closed for this page only.
    }
  };
}

/**
 * The same, closed for this login alone. For what was done with the person's
 * account: whoever used another login of theirs cannot close it here, so a
 * notice of any such kind takes this one.
 */
function useLoginNotice(
  storedAs: string,
  at: string | undefined,
): (() => void) | undefined {
  const login = useMe()?.user?.login_session_id ?? "";
  return useDatedNotice(storedAs, at && `${login} ${at}`);
}

/** A note to the person, with the button that closes it. */
function PersonalNotice(props: {
  slot: string;
  close: () => void;
  closeLabel: string;
  children: ReactNode;
}) {
  return (
    <Alert
      variant="amber"
      data-slot={props.slot}
      className="items-center rounded-none border-x-0 border-t-0 md:px-[var(--werft-gutter)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <Text className="text-foreground wrap-anywhere">{props.children}</Text>
        <Button type="button" variant="outline" size="sm" onClick={props.close}>
          {props.closeLabel}
        </Button>
      </div>
    </Alert>
  );
}

/** Every change is named, so that a later one does not cover an earlier one. */
function LoginMethodChanges(props: {
  changes: NonNullable<
    NonNullable<AuthMeResponse["user"]>["login_methods_changed"]
  >;
  when: (at: string) => string;
}) {
  const { t, locale } = useI18n();
  const nameOf = (method: string | null) =>
    method ?? t("loginMethods.password");
  const [latest, ...earlier] = props.changes;
  if (latest === undefined) return null;
  if (earlier.length === 0) {
    return t(
      latest.change === "linked"
        ? "shell.loginMethods.linked"
        : "shell.loginMethods.unlinked",
      { when: props.when(latest.at), name: nameOf(latest.method) },
    );
  }
  return t("shell.loginMethods.many", {
    count: props.changes.length,
    changes: new Intl.ListFormat(locale).format(
      props.changes.map(({ change, method }) =>
        t(
          change === "linked"
            ? "shell.loginMethods.many.linked"
            : "shell.loginMethods.many.unlinked",
          { name: nameOf(method) },
        ),
      ),
    ),
  });
}

/**
 * How often `me` is read again: as long as the server waits before it asks
 * Slack again, and only while the account could not be checked.
 */
export const slackAccountRefetchMs = (
  account: AuthMeResponse["slack_account"],
): number | false => (account === undefined ? false : 30_000);

/**
 * Why the person's Slack account could not be checked, asked again until it
 * is; then every screen is read again, since more of it is theirs to see.
 */
function useSlackAccountNotice() {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const unknown = useQuery({
    ...meQuery(client),
    refetchInterval: (query) =>
      slackAccountRefetchMs(query.state.data?.slack_account),
  }).data?.slack_account;
  const before = useRef(unknown);
  useEffect(() => {
    if (before.current !== undefined && unknown === undefined) {
      void queryClient.invalidateQueries();
    }
    before.current = unknown;
  }, [unknown, queryClient]);
  return unknown;
}

/**
 * Standing notes above every console page. Checkpoints a test installation
 * gave up when it was switched back on are for the people who run it
 * (admins), and stay until one of them closes the note, which closes it for
 * all of them.
 */
export function InstallationNotices() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const manages = useHasPermission("workspace.manage");
  const key = scopedKey(client, "lost-checkpoint-notices");
  const read = useQuery({
    queryKey: key,
    queryFn: () =>
      unwrap(
        client.GET("/v1/lost-checkpoint-notices"),
      ) as Promise<LostCheckpointNotices>,
    enabled: manages,
    // A server from before the notices answers 404: nothing to show, and
    // nothing to keep asking for.
    retry: false,
    refetchInterval: (query) =>
      query.state.status === "error" ? false : NOTICES_REFETCH_MS,
  });
  const close = useMutation<LostCheckpointNotices, ApiError, string[]>({
    // Everything that was read and nothing else, as many at a time as one
    // request takes. The last answer is what the server still holds open: a
    // restart since the read stays.
    mutationFn: async (ids) => {
      let left: LostCheckpointNotices = { notices: [] };
      for (let from = 0; from < ids.length; from += CLOSE_BATCH) {
        left = await unwrap(
          client.POST("/v1/lost-checkpoint-notices/close", {
            body: { ids: ids.slice(from, from + CLOSE_BATCH) },
          }),
        );
      }
      return left;
    },
    onSuccess: (left) => queryClient.setQueryData(key, left),
    // Some may have closed before the failure: show what is open now.
    onError: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const notices = read.data?.notices ?? [];
  const lost = manages && notices.length > 0;
  const user = useMe()?.user;
  const closeOwnerNotice = useDatedNotice(
    "werft.primaryOwnerNoticeClosed",
    user?.primary_owner_since,
  );
  const deletions = user?.booked_deletions;
  const released = user?.deletions_released;
  const closeReleased = useLoginNotice(
    "werft.deletionsReleasedNoticeClosed",
    released?.at,
  );
  const revokedKeys = user?.api_keys_revoked ?? [];
  const closeKeysNotice = useDatedNotice(
    "werft.keysRevokedNoticeClosed",
    revokedKeys[0]?.revoked_at,
  );
  const given = user?.primary_owner_given;
  const closeGiven = useLoginNotice(
    "werft.primaryOwnerGivenNoticeClosed",
    given?.at,
  );
  const slackEnded = user?.slack_notices_ended;
  const closeSlackEnded = useLoginNotice(
    "werft.slackNoticesEndedNoticeClosed",
    slackEnded?.at,
  );
  const changes = user?.login_methods_changed ?? [];
  const closeChanges = useLoginNotice(
    "werft.loginMethodsNoticeClosed",
    changes[0]?.at,
  );
  const when = (at: string) => dateAndTime(locale, at);
  const slackAccount = useSlackAccountNotice();
  const shown =
    lost ||
    closeGiven !== undefined ||
    closeSlackEnded !== undefined ||
    closeReleased !== undefined ||
    closeChanges !== undefined ||
    closeOwnerNotice !== undefined ||
    closeKeysNotice !== undefined ||
    slackAccount !== undefined;

  // The session chat sizes itself to the screen; it has to know how much of
  // that this takes, which changes as the text wraps.
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    const shell = element?.parentElement;
    if (!shown || !element || !shell) return;
    const measure = () =>
      shell.style.setProperty(NOTICE_HEIGHT, `${element.offsetHeight}px`);
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      shell.style.removeProperty(NOTICE_HEIGHT);
    };
  }, [shown]);

  if (!shown) return null;
  const count = notices.reduce((sum, notice) => sum + notice.sessions, 0);
  return (
    <div ref={box} data-slot="installation-notice">
      {given && closeGiven ? (
        <PersonalNotice
          slot="primary-owner-given"
          close={closeGiven}
          closeLabel={t("shell.ownerGiven.close")}
        >
          {t(
            given.password
              ? "shell.ownerGiven.password"
              : "shell.ownerGiven.sso",
            { when: when(given.at), name: given.to_name },
          )}
        </PersonalNotice>
      ) : null}
      {closeChanges ? (
        <PersonalNotice
          slot="login-methods-changed"
          close={closeChanges}
          closeLabel={t("shell.loginMethods.close")}
        >
          <LoginMethodChanges changes={changes} when={when} />{" "}
          <Link asChild underline="always">
            <RouterLink to="/account" hash="login-methods">
              {t("shell.loginMethods.open")}
            </RouterLink>
          </Link>
        </PersonalNotice>
      ) : null}
      {slackEnded && closeSlackEnded ? (
        <PersonalNotice
          slot="slack-notices-ended"
          close={closeSlackEnded}
          closeLabel={t("shell.slackEnded.close")}
        >
          {slackEnded.by_name === null
            ? t("shell.slackEnded.slack", { when: when(slackEnded.at) })
            : t("shell.slackEnded.person", {
                when: when(slackEnded.at),
                name: slackEnded.by_name,
              })}{" "}
          <Link asChild underline="always">
            <RouterLink to="/settings/workspace/integrations/slack">
              {t("shell.slackEnded.open")}
            </RouterLink>
          </Link>
        </PersonalNotice>
      ) : null}
      {released && closeReleased ? (
        <PersonalNotice
          slot="deletions-released"
          close={closeReleased}
          closeLabel={t("shell.deletionsReleased.close")}
        >
          {t(
            released.count === 1
              ? "shell.deletionsReleased.one"
              : "shell.deletionsReleased",
            { count: released.count, when: when(released.at) },
          )}{" "}
          <Link asChild underline="always">
            <RouterLink to="/sessions/hidden">
              {t("shell.primaryOwner.deletionsOpen")}
            </RouterLink>
          </Link>
        </PersonalNotice>
      ) : null}
      {slackAccount ? (
        <Alert
          variant="amber"
          className="items-center rounded-none border-x-0 border-t-0 md:px-[var(--werft-gutter)]"
        >
          <Text className="text-foreground">
            {slackAccount === "unreadable"
              ? t("shell.slackAccount.unreadable")
              : t("shell.slackAccount.unconfirmed")}
          </Text>
        </Alert>
      ) : null}
      {closeKeysNotice ? (
        <Alert
          variant="amber"
          className="items-center rounded-none border-x-0 border-t-0 md:px-[var(--werft-gutter)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <Text className="text-foreground wrap-anywhere">
              {revokedKeys.length === 1
                ? t("shell.keysRevoked.one", {
                    name: revokedKeys[0]?.name ?? t("apiKeys.unnamed"),
                  })
                : t("shell.keysRevoked.many", {
                    count: revokedKeys.length,
                  })}{" "}
              <Link asChild underline="always">
                <RouterLink to="/account" hash="api-keys">
                  {t("shell.keysRevoked.open")}
                </RouterLink>
              </Link>
            </Text>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={closeKeysNotice}
            >
              {t("shell.keysRevoked.close")}
            </Button>
          </div>
        </Alert>
      ) : null}
      {closeOwnerNotice ? (
        <Alert
          variant="blue"
          className="items-center rounded-none border-x-0 border-t-0 md:px-[var(--werft-gutter)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <Text className="text-foreground">
              {t("shell.primaryOwner")}
              {deletions ? (
                <>
                  {" "}
                  {t(
                    deletions.count === 1
                      ? "shell.primaryOwner.deletion"
                      : "shell.primaryOwner.deletions",
                    {
                      count: deletions.count,
                      when: when(deletions.first_at),
                    },
                  )}{" "}
                  <Link asChild underline="always">
                    <RouterLink to="/sessions/hidden">
                      {t("shell.primaryOwner.deletionsOpen")}
                    </RouterLink>
                  </Link>
                </>
              ) : null}
            </Text>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={closeOwnerNotice}
            >
              {t("shell.primaryOwner.close")}
            </Button>
          </div>
        </Alert>
      ) : null}
      {lost ? (
        <Alert
          variant="amber"
          // One line beside a taller button: the icon centres on the row. The
          // page frame's gutter, so the icon starts on the page's left line.
          className="items-center rounded-none border-x-0 border-t-0 md:px-[var(--werft-gutter)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <Text className="text-foreground">
              {t("shell.lostCheckpoints", { count })}
            </Text>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={close.isPending}
              once={true}
              onClick={() => close.mutate(notices.map((notice) => notice.id))}
            >
              {t("shell.lostCheckpoints.close")}
            </Button>
          </div>
          {close.error ? (
            <FormError>
              {t("shell.lostCheckpoints.closeFailed")}{" "}
              {t(errorKey(close.error.code))}
            </FormError>
          ) : null}
        </Alert>
      ) : null}
    </div>
  );
}
