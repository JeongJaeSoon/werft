import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { defaultParseSearch } from "@tanstack/react-router";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type { SystemNoticeItem, UserLocale } from "@werft-ai/contracts";
import type { NoticeIcon as IconName } from "@werft-ai/contracts/notices";
import { useWerft } from "@werft-ai/react";
import { formatTableDateTime } from "@werft-ai/ui";
import {
  Ban,
  Bell,
  Building2,
  Clock,
  Crown,
  DoorClosed,
  DoorOpen,
  EyeOff,
  Globe,
  GlobeX,
  KeyRound,
  LockKeyhole,
  LogIn,
  type LucideIcon,
  PackageX,
  RectangleEllipsis,
  ShieldMinus,
  Trash2,
  Undo2,
  Unlink,
  Unplug,
  UserRoundMinus,
  UserRoundPlus,
  UserRoundX,
} from "lucide-react";
import { useEffect } from "react";
import { scopedKey } from "../api/queries.ts";
import { useMe } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";

export type NoticePart = SystemNoticeItem["title"][number];

const REFETCH_MS = 30_000;

const systemNoticesKey = (client: ApiClient) =>
  scopedKey(client, "system-notices");

const systemNoticesQuery = (client: ApiClient, locale: UserLocale) =>
  queryOptions({
    queryKey: [...systemNoticesKey(client), locale] as const,
    queryFn: () =>
      unwrap(client.GET("/v1/notices", { params: { query: { locale } } })),
    refetchInterval: REFETCH_MS,
    retry: false,
  });

/** The reader's notices, newest first: one read for the tab, the line on top and the menu's number. */
export function useSystemNotices() {
  const { client } = useWerft();
  const { locale } = useI18n();
  const enabled = useMe()?.principal.kind === "user";
  const read = useQuery({ ...systemNoticesQuery(client, locale), enabled });
  // A failed read again leaves what was read before.
  const items: readonly SystemNoticeItem[] = read.data?.items ?? [];
  return {
    items,
    /** What is left to do: the inbox lists it with the rest and the menu counts it. */
    todos: items.filter(({ todo }) => todo !== null),
    error: read.error,
    retry: () => void read.refetch(),
    known: !enabled || read.isSuccess,
  };
}

/** Anything the reader did here may have finished what a notice asks for. */
export function useNoticesFollowActions() {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  useEffect(
    () =>
      queryClient.getMutationCache().subscribe((event) => {
        if (event.type !== "updated" || event.action.type !== "success") return;
        void queryClient.invalidateQueries({
          queryKey: systemNoticesKey(client),
        });
      }),
    [client, queryClient],
  );
}

/** Marks the notice read, here at once. */
export function useReadNotice() {
  const { client } = useWerft();
  const { locale } = useI18n();
  const queryClient = useQueryClient();
  const { queryKey } = systemNoticesQuery(client, locale);
  return useMutation({
    mutationFn: (id: string) =>
      unwrap(client.POST("/v1/notices/read", { body: { ids: [id] } })),
    onMutate: async (id) => {
      // A read already on its way would bring it back unread.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(
        queryKey,
        (now) =>
          now && {
            ...now,
            items: now.items.map((item) =>
              item.id === id ? { ...item, read: true } : item,
            ),
          },
      );
    },
  }).mutate;
}

const ICONS: Record<IconName, LucideIcon> = {
  ban: Ban,
  "building-2": Building2,
  clock: Clock,
  crown: Crown,
  "door-closed": DoorClosed,
  "door-open": DoorOpen,
  "eye-off": EyeOff,
  globe: Globe,
  "globe-x": GlobeX,
  "key-round": KeyRound,
  "lock-keyhole": LockKeyhole,
  "log-in": LogIn,
  "package-x": PackageX,
  "rectangle-ellipsis": RectangleEllipsis,
  "shield-minus": ShieldMinus,
  "trash-2": Trash2,
  "undo-2": Undo2,
  unlink: Unlink,
  unplug: Unplug,
  "user-round-minus": UserRoundMinus,
  "user-round-plus": UserRoundPlus,
  "user-round-x": UserRoundX,
};

/** What happened, in the place other rows have a face. The title says it in words. */
export function NoticeIcon({ name }: { readonly name: string }) {
  // A newer server may name one this page has not.
  const Icon = Object.hasOwn(ICONS, name) ? ICONS[name as IconName] : Bell;
  return (
    <span
      aria-hidden="true"
      data-icon={name}
      className="inline-grid size-8 flex-none place-items-center rounded-row bg-hover text-subtle-foreground"
    >
      <Icon className="size-4.5" strokeWidth={1.5} />
    </span>
  );
}

/** The parts as one text. */
export function useNoticeText(): (
  parts: readonly NoticePart[],
  now?: number,
) => string {
  const { locale } = useI18n();
  return (parts, now) =>
    parts
      .map((part, index) => {
        if ("text" in part) return part.text;
        if ("person" in part) return part.person.name;
        if ("channel" in part) return part.channel;
        return formatTableDateTime(part.at, locale, {
          now: part.day ? undefined : now,
          dateAlone: part.day,
          inSentence: index > 0,
        });
      })
      .join("");
}

/** Where a notice opens, as the router takes it. */
export function noticeTarget(path: string) {
  const { pathname, search, hash } = new URL(path, "https://x.invalid");
  return {
    to: pathname,
    search: defaultParseSearch(search),
    hash: hash.slice(1),
  } as never as { to: "/inbox" };
}

export function UnreadDot() {
  const { t } = useI18n();
  return (
    <span
      role="img"
      aria-label={t("inbox.notice.unread")}
      className="size-2 flex-none rounded-full bg-primary"
    />
  );
}
