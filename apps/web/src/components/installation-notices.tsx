import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  AuthMeResponse,
  InstallationStatus,
  LostCheckpointNotices,
} from "@werft-ai/contracts";
import { meQuery, scopedKey } from "@werft-ai/core";
import { type Locale, useWerft } from "@werft-ai/react";
import {
  Alert,
  Button,
  formatBytes,
  Link,
  RefusalNote,
  SettingRow,
  Text,
} from "@werft-ai/ui";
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
import { NoticeBand, useNoticeBand } from "./notice-band.tsx";
import { useNoticesFollowActions } from "./system-notices.tsx";

// Another owner may close it, and a restart may add to it.
const NOTICES_REFETCH_MS = 60_000;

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
    refetchInterval: NOTICES_REFETCH_MS,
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

const diskGuide = (locale: Locale, anchor: string) =>
  `${docsSiteUrl(locale)}run-server/self-hosting/reference/storage/#${anchor}`;

/** Little is left of the disk the sessions' workspaces are on, and what to do. */
export function LowDiskNotice() {
  const { t, locale } = useI18n();
  const disk = useInstallationStatus()?.workspace_disk;
  if (disk?.state !== "low") return null;
  return (
    <Alert variant="amber" role="status" data-slot="low-disk">
      <Text className="text-foreground">
        {t("limits.disk.low", {
          free: formatBytes(disk.free_bytes, locale),
          total: formatBytes(disk.total_bytes, locale),
        })}{" "}
        <Link
          underline="always"
          href={diskGuide(locale, "disk-warning")}
          target="_blank"
          newTabLabel={t("shell.docsNewTab")}
        >
          {t("limits.disk.guide")}
        </Link>
      </Text>
    </Alert>
  );
}

/** How much is left of that disk, or that Werft does not know. */
export function WorkspaceDiskRow() {
  const { t, locale } = useI18n();
  const disk = useInstallationStatus()?.workspace_disk;
  if (disk === undefined) return null;
  const cluster = disk.state === "unmeasured" && disk.reason === "cluster";
  return (
    <SettingRow
      id="workspace_disk"
      title={t("limits.disk.title")}
      {...(disk.state === "unmeasured"
        ? {
            description: t(
              cluster ? "limits.disk.cluster" : "limits.disk.unreadable",
            ),
            ...(cluster
              ? { status: t("limits.disk.notMeasured") }
              : { warning: t("limits.disk.unknown") }),
          }
        : {
            description: t("limits.disk.hint"),
            status: `${formatBytes(disk.free_bytes, locale)} / ${formatBytes(disk.total_bytes, locale)}`,
            ...(disk.state === "low" && { warning: t("limits.disk.little") }),
          })}
      details={
        <Link
          underline="always"
          href={diskGuide(
            locale,
            cluster ? "kubernetes-storage" : "disk-warning",
          )}
          target="_blank"
          newTabLabel={t("shell.docsNewTab")}
        >
          {t("limits.disk.guide")}
        </Link>
      }
    />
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
  const { t } = useI18n();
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
  const closeTeamManagers = useDatedNotice(
    "werft.teamManagersNoticeClosed",
    user?.team_managers_made_at,
  );
  useNoticesFollowActions();
  const band = useNoticeBand();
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
    band !== undefined ||
    closeTeamManagers !== undefined ||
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
      {closeTeamManagers ? (
        <PersonalNotice
          slot="team-managers-made"
          close={closeTeamManagers}
          closeLabel={t("shell.teamManagersMade.close")}
        >
          {t("shell.teamManagersMade")}{" "}
          <Link asChild underline="always">
            <RouterLink to="/teams">
              {t("shell.teamManagersMade.open")}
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
      {band ? <NoticeBand {...band} /> : null}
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
