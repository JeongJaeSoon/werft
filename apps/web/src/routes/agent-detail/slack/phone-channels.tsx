import {
  PhoneMenu,
  PhoneMenuRow,
  RowList,
  SettingRow,
  Sheet,
  SheetContent,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { useI18n } from "../../../i18n/i18n.tsx";

/** One channel's parts, which a table row and a phone's sheet both draw. */
export type ChannelView = {
  readonly id: string;
  readonly name: string;
  /** The one state a phone's row has room for. */
  readonly state: ReactNode;
  /** Why the channel is dead and how to mend it, said in the row itself. */
  readonly dead: string | undefined;
  readonly badges: ReactNode;
  /** The state's reason in full. */
  readonly why: ReactNode;
  readonly listen: ReactNode;
  readonly report: ReactNode;
  /** Null when the server knows no agent account. */
  readonly account: ReactNode;
  readonly use: ReactNode;
};

/** A phone's channels: a row each, and a press opens its settings in a sheet. */
export function PhoneChannels({
  views,
  open,
  onOpen,
  messages,
}: {
  readonly views: readonly ChannelView[];
  /** The view whose sheet is open. */
  readonly open: ChannelView | undefined;
  readonly onOpen: (id: string | null) => void;
  /** What the last save said: the sheet covers the page's own. */
  readonly messages: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <>
      <PhoneMenu aria-label={t("slack.channels")}>
        {views.map((view) => (
          <li key={view.id}>
            <PhoneMenuRow
              asChild
              chevron
              lead={null}
              title={view.name}
              description={view.dead}
              end={view.state}
            >
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={() => onOpen(view.id)}
              />
            </PhoneMenuRow>
          </li>
        ))}
      </PhoneMenu>
      <Sheet
        open={open !== undefined}
        onOpenChange={(next) => {
          if (!next) onOpen(null);
        }}
      >
        {open ? (
          <SheetContent title={open.name} closeLabel={t("common.close")}>
            <div className="flex min-w-0 flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {open.badges}
              </div>
              {open.why}
              {messages}
              {/* The sheet has its own margin. */}
              <RowList variant="joined" framed={false} className="[&>li]:px-0">
                <SettingRow
                  title={t("agentSlack.listen.column")}
                  actions={open.listen}
                />
                <SettingRow
                  title={t("slack.reportColumn")}
                  actions={open.report}
                />
                {open.account ? (
                  <SettingRow
                    title={t("slack.agentAccount.column")}
                    actions={open.account}
                  />
                ) : null}
                <SettingRow title={t("slack.useColumn")} actions={open.use} />
              </RowList>
            </div>
          </SheetContent>
        ) : null}
      </Sheet>
    </>
  );
}
