import { Link as RouterLink } from "@tanstack/react-router";
import type { SharedChannelsSetting } from "@werft-ai/contracts";
import {
  APP_NAV_BESIDE,
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  focusBack,
  Link,
  SettingRow,
  Sheet,
  SheetContent,
  Switch,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import { type ReactNode, type RefObject, useId } from "react";
import { type MessageKey, useI18n } from "../../../i18n/i18n.tsx";
import type { Binding } from "./shared.ts";

/** A channel's settings: a sheet from the bottom on a phone, else a dialog. */
export function ChannelSettingsWindow({
  title,
  note,
  open,
  opener,
  onClose,
  children,
}: {
  readonly title: string;
  /** One line under the title. */
  readonly note: string | null;
  readonly open: boolean;
  /** The menu button that opened it, which gets the keyboard back. */
  readonly opener: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const noteId = useId();
  const phone = !useMediaQuery(APP_NAV_BESIDE, true);
  const line = note ? (
    <Text variant="sub" id={noteId}>
      {note}
    </Text>
  ) : null;
  const onOpenChange = (next: boolean) => {
    if (!next) onClose();
  };
  const content = {
    "aria-describedby": note ? noteId : undefined,
    onCloseAutoFocus: (event: Event) => focusBack(opener.current)(event),
  };
  if (phone)
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          title={title}
          closeLabel={t("common.close")}
          className="[--werft-control-height:--spacing(11)]"
          {...content}
        >
          {line}
          {children}
        </SheetContent>
      </Sheet>
    );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent {...content}>
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">
            {title}
          </DialogTitle>
          {line}
        </DialogHeader>
        {children}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("common.close")}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const USES = [
  {
    use: "shared_tools",
    allowedBy: "shared_channel_tools",
    title: "sharedChannels.tools",
    hint: "sharedChannels.channelToolsHint",
  },
  {
    use: "shared_files",
    allowedBy: "shared_channel_files",
    title: "sharedChannels.files",
    hint: "sharedChannels.channelFilesHint",
  },
] as const;
export type SharedUse = (typeof USES)[number]["use"];

/** What a channel shared with another organization does, in the channel list. */
export function sharedChannelLine(
  row: Binding,
  allowed: SharedChannelsSetting | undefined,
): MessageKey {
  if (allowed?.shared_channel_calls === false) return "sharedChannels.row.off";
  const tools = row.shared_tools && allowed?.shared_channel_tools;
  const files = row.shared_files && allowed?.shared_channel_files;
  if (tools && files) return "sharedChannels.row.both";
  if (tools) return "sharedChannels.row.tools";
  return files ? "sharedChannels.row.files" : "sharedChannels.row.none";
}

/** What a channel shared with another organization may turn on, one row each. */
export function SharedUseRows({
  row,
  allowed,
  busy,
  refused,
  refusalId,
  onChange,
}: {
  readonly row: Binding;
  readonly allowed: SharedChannelsSetting | undefined;
  readonly busy: boolean;
  /** The one whose last save the server refused. */
  readonly refused: SharedUse | null;
  readonly refusalId: string;
  readonly onChange: (use: SharedUse, on: boolean) => void;
}) {
  const { t } = useI18n();
  return USES.map(({ use, allowedBy, title, hint }) => {
    const open =
      allowed?.shared_channel_calls === true && allowed[allowedBy] === true;
    return (
      <SettingRow
        key={use}
        title={t(title)}
        badge={
          refused === use ? (
            <Badge variant="red">{t("slack.listenRefused")}</Badge>
          ) : undefined
        }
        description={t(open ? hint : "sharedChannels.workspaceOff")}
        control={
          <Switch
            checked={open && row[use] === true}
            disabled={!open}
            aria-disabled={busy || undefined}
            aria-invalid={refused === use || undefined}
            aria-describedby={refused === use ? refusalId : undefined}
            onCheckedChange={(on) => onChange(use, on)}
          />
        }
      />
    );
  });
}

/** The way to the workspace's own switches, while one of them is off. */
export function SharedUseLink({
  allowed,
}: {
  readonly allowed: SharedChannelsSetting | undefined;
}) {
  const { t } = useI18n();
  if (
    allowed?.shared_channel_calls &&
    allowed.shared_channel_tools &&
    allowed.shared_channel_files
  )
    return null;
  return (
    <Text variant="sub">
      <Link asChild underline="always">
        <RouterLink
          to="/settings/workspace/integrations/slack"
          hash="slack-shared"
        >
          {t("sharedChannels.toWorkspace")}
        </RouterLink>
      </Link>
    </Text>
  );
}
