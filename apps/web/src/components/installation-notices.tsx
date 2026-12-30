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
import { Alert, Button, Link, RefusalNote, Text } from "@werft-ai/ui";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { docsSiteUrl } from "../docs-site.ts";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import type { MessageKey } from "../i18n/ko.ts";
import { refresh } from "../new-version.ts";
import { useAppServices } from "../services.tsx";

// Another owner may close it, and a restart may add to it.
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

/** What the server tells the people who run the installation (owners) of it. */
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
          href={`${docsSiteUrl(locale)}run-server/self-hosting/prepare-storage/`}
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

/** An owner added: alone, and as one of several. */
const ADDED_SAID = {
  role_change: [
    "shell.adminsAdded.role_change",
    "shell.adminsAdded.many.role_change",
  ],
  invite: ["shell.adminsAdded.invite", "shell.adminsAdded.many.invite"],
  own_invite: [
    "shell.adminsAdded.own_invite",
    "shell.adminsAdded.many.own_invite",
  ],
  operator: ["shell.adminsAdded.operator", "shell.adminsAdded.many.operator"],
  you_by_role_change: [
    "shell.adminsAdded.you_by_role_change",
    "shell.adminsAdded.many.you_by_role_change",
  ],
  you_by_operator: [
    "shell.adminsAdded.you_by_operator",
    "shell.adminsAdded.many.you_by_operator",
  ],
} as const;

/** The same of the owners added, each with who added them. */
function AdminsAdded(props: {
  added: NonNullable<NonNullable<AuthMeResponse["user"]>["owners_added"]>;
  when: (at: string) => string;
}) {
  const { t, locale } = useI18n();
  const [latest, ...earlier] = props.added;
  if (latest === undefined) return null;
  if (earlier.length === 0) {
    return t(ADDED_SAID[latest.via][0], {
      when: props.when(latest.at),
      name: latest.owner_name,
      by: latest.by_name ?? "",
    });
  }
  return t("shell.adminsAdded.many", {
    count: props.added.length,
    admins: new Intl.ListFormat(locale).format(
      props.added.map(({ via, owner_name, by_name }) =>
        t(ADDED_SAID[via][1], { name: owner_name, by: by_name ?? "" }),
      ),
    ),
  });
}

type SlackNotices = Pick<
  AuthMeResponse,
  "slack_account" | "slack_channel_members"
>;

/**
 * How often `me` is read again: each half minute while something of Slack
 * could not be checked, so a check that passes is told soon; otherwise often
 * enough for an open console to say that one began to fail.
 */
export const slackNoticesRefetchMs = (me: SlackNotices | undefined): number =>
  me?.slack_account === undefined && me?.slack_channel_members === undefined
    ? NOTICES_REFETCH_MS
    : 30_000;

/**
 * What of Slack could not be checked, asked again until it is; then every
 * screen is read again, since more of it is theirs to see.
 */
function useSlackNotices(): SlackNotices {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const me = useQuery({
    ...meQuery(client),
    refetchInterval: (query) => slackNoticesRefetchMs(query.state.data),
  }).data;
  const account = me?.slack_account !== undefined;
  const members = me?.slack_channel_members !== undefined;
  const before = useRef({ account, members });
  useEffect(() => {
    const was = before.current;
    before.current = { account, members };
    if ((was.account && !account) || (was.members && !members)) {
      void queryClient.invalidateQueries();
    }
  }, [account, members, queryClient]);
  return me ?? {};
}

type ChannelMembers = NonNullable<AuthMeResponse["slack_channel_members"]>;

/** What was found, and what comes next: Werft asks again, or someone acts. */
const MEMBERS_SAID = {
  unreachable: [
    "shell.slackMembers.unreachable",
    "shell.slackMembers.next.wait",
  ],
  timeout: ["shell.slackMembers.timeout", "shell.slackMembers.next.wait"],
  rate_limited: [
    "shell.slackMembers.rate_limited",
    "shell.slackMembers.next.wait",
  ],
  unreadable: ["shell.slackMembers.unreadable", "shell.slackMembers.next.wait"],
  unknown: ["shell.slackMembers.unknown", "shell.slackMembers.next.wait"],
  disconnected: [
    "shell.slackMembers.disconnected",
    "shell.slackMembers.next.disconnected",
  ],
  credentials: [
    "shell.slackMembers.credentials",
    "shell.slackMembers.next.credentials",
  ],
  missing_scope: [
    "shell.slackMembers.missing_scope",
    "shell.slackMembers.next.missing_scope",
  ],
} as const satisfies Record<
  Exclude<ChannelMembers["cause"], "not_linked">,
  readonly [found: MessageKey, next: MessageKey]
>;

const MINUTE_MS = 60_000;

function SlackChannelMembersNotice({
  cause,
  again,
}: {
  cause: keyof typeof MEMBERS_SAID;
  again: ChannelMembers["check_again_at"];
}) {
  const { t, locale } = useI18n();
  // The minute after the wait ends: never one that has not come to its end.
  const time =
    again &&
    new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
    }).format(Math.ceil(Date.parse(again) / MINUTE_MS) * MINUTE_MS);
  const [found, next] = MEMBERS_SAID[cause];
  return [
    t(found),
    t("shell.slackMembers.meanwhile"),
    time ? t("shell.slackMembers.next.at", { time }) : t(next),
  ].join(" ");
}

/**
 * Standing notes above every console page. Checkpoints a test installation
 * gave up when it was switched back on are for the people who run it
 * (owners), and stay until one of them closes the note, which closes it for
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
  const closeTeamManagers = useDatedNotice(
    "werft.teamManagersNoticeClosed",
    user?.team_managers_made_at,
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
  const added = user?.owners_added ?? [];
  const closeAdded = useLoginNotice(
    "werft.adminsAddedNoticeClosed",
    added[0]?.at,
  );
  const when = (at: string) => dateAndTime(locale, at);
  const { slack_account: slackAccount, slack_channel_members: slackMembers } =
    useSlackNotices();
  const notLinked = slackMembers?.cause === "not_linked";
  // It has no date, so one close lasts for the login.
  const closeNotLinked = useLoginNotice(
    "werft.slackNotLinkedNoticeClosed",
    notLinked ? "not_linked" : undefined,
  );
  const uncheckedMembers =
    slackMembers && slackMembers.cause !== "not_linked"
      ? { cause: slackMembers.cause, again: slackMembers.check_again_at }
      : undefined;
  const services = useAppServices();
  const newVersion = useSyncExternalStore(
    services.newVersion.subscribe,
    services.newVersion.get,
  );
  const shown =
    newVersion ||
    lost ||
    closeGiven !== undefined ||
    closeSlackEnded !== undefined ||
    closeReleased !== undefined ||
    closeChanges !== undefined ||
    closeAdded !== undefined ||
    closeOwnerNotice !== undefined ||
    closeTeamManagers !== undefined ||
    closeKeysNotice !== undefined ||
    slackAccount !== undefined ||
    closeNotLinked !== undefined ||
    uncheckedMembers !== undefined;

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
      {newVersion ? <NewVersionNotice /> : null}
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
      {closeTeamManagers ? (
        <PersonalNotice
          slot="team-managers-made"
          close={closeTeamManagers}
          closeLabel={t("shell.teamManagersMade.close")}
        >
          {t("shell.teamManagersMade")}{" "}
          <Link asChild underline="always">
            <RouterLink to="/members/teams">
              {t("shell.teamManagersMade.open")}
            </RouterLink>
          </Link>
        </PersonalNotice>
      ) : null}
      {closeAdded ? (
        <PersonalNotice
          slot="admins-added"
          close={closeAdded}
          closeLabel={t("shell.adminsAdded.close")}
        >
          <AdminsAdded added={added} when={when} />{" "}
          <Link asChild underline="always">
            <RouterLink to="/members">{t("shell.adminsAdded.open")}</RouterLink>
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
      {closeNotLinked ? (
        <PersonalNotice
          slot="slack-channel-members"
          close={closeNotLinked}
          closeLabel={t("shell.slackMembers.not_linked.close")}
        >
          {t("shell.slackMembers.not_linked")}{" "}
          <Link asChild underline="always">
            <RouterLink to="/account" hash="linked-accounts">
              {t("shell.slackMembers.not_linked.open")}
            </RouterLink>
          </Link>
        </PersonalNotice>
      ) : null}
      {uncheckedMembers ? (
        <Alert
          variant="amber"
          data-slot="slack-channel-members"
          className="items-center rounded-none border-x-0 border-t-0 md:px-[var(--werft-gutter)]"
        >
          <Text className="text-foreground wrap-anywhere">
            <SlackChannelMembersNotice {...uncheckedMembers} />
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
            <RefusalNote>
              {t("shell.lostCheckpoints.closeFailed")}{" "}
              {t(errorKey(close.error.code))}
            </RefusalNote>
          ) : null}
        </Alert>
      ) : null}
    </div>
  );
}

function NewVersionNotice() {
  const { t } = useI18n();
  // Empty first: not every screen reader says the words of a live region that
  // came with them.
  const [said, setSaid] = useState(false);
  useEffect(() => {
    const fill = setTimeout(() => setSaid(true), 50);
    return () => clearTimeout(fill);
  }, []);
  return (
    <div aria-live="polite">
      {said ? (
        <Alert
          variant="blue"
          data-slot="new-version"
          className="items-center rounded-none border-x-0 border-t-0 md:px-[var(--werft-gutter)]"
        >
          <div className="flex items-center justify-between gap-x-4">
            <Text className="text-foreground">{t("shell.newVersion")}</Text>
            <Button type="button" variant="outline" size="sm" onClick={refresh}>
              {t("shell.newVersion.refresh")}
            </Button>
          </div>
        </Alert>
      ) : null}
    </div>
  );
}
