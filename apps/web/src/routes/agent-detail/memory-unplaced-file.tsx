import { useQuery } from "@tanstack/react-query";
import { useWerft } from "@werft-ai/react";
import { Markdown } from "@werft-ai/react/components";
import {
  APP_NAV_BESIDE,
  Button,
  CodeBlock,
  Heading,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import {
  ArrowLeft,
  CircleMinus,
  EyeOff,
  Folder,
  FolderInput,
  Trash2,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { LoadFailure } from "../../components/load-failure.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { shownBody, shownPath, withoutFrontMatter } from "./memory-text.ts";
import {
  nameOf,
  type UnplacedFile,
  unplacedFileQuery,
} from "./memory-unplaced-data.ts";

/** A file's text: drawn, or as it stands with its front matter. */
export function FileText({
  agentId,
  file,
  source = false,
}: {
  readonly agentId: string;
  readonly file: UnplacedFile;
  readonly source?: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const read = useQuery(unplacedFileQuery(client, agentId, file));
  if (read.data === undefined) {
    return read.error ? (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    ) : (
      <Skeleton lines={3} label={t("agent.memory.unplaced.bodyLoading")} />
    );
  }
  const body = shownBody(read.data.body);
  return source ? (
    <CodeBlock dir="ltr" translate="no">
      {body}
    </CodeBlock>
  ) : (
    <div dir="auto">
      <Markdown
        text={withoutFrontMatter(body)}
        tableLabel={t("agent.memory.unplaced.table")}
        newTabLabel={t("agent.memory.unplaced.newTab")}
      />
    </div>
  );
}

/** One file, with what can be done to it and who can hear it. */
export function UnplacedDocument({
  agentId,
  file,
  onBack,
  onMove,
  onDelete,
}: {
  readonly agentId: string;
  readonly file: UnplacedFile;
  readonly onBack: () => void;
  readonly onMove: () => void;
  readonly onDelete: () => void;
}) {
  const { t } = useI18n();
  const phone = !useMediaQuery(APP_NAV_BESIDE, true);
  const [source, setSource] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  // On a phone the file takes the list's place, and the keyboard with it.
  useEffect(() => {
    if (phone) title.current?.focus();
  }, [phone]);
  return (
    <>
      <article
        aria-labelledby={titleId}
        className="flex min-w-0 flex-col gap-3"
      >
        <Button
          type="button"
          variant="link"
          className="w-fit px-0 md:hidden"
          onClick={onBack}
        >
          <ArrowLeft aria-hidden="true" />
          {t("agent.memory.unplaced.files")}
        </Button>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <Text
            variant="sub"
            className="flex min-w-0 flex-wrap items-center gap-x-2"
          >
            <Folder
              aria-hidden="true"
              className="size-4 shrink-0"
              strokeWidth={1.5}
            />
            <span>{t("agent.memory.unplaced.title")}</span>
            <span aria-hidden="true">/</span>
            <span
              dir="ltr"
              translate="no"
              className="min-w-0 font-mono wrap-anywhere"
            >
              {shownPath(file.path)}
            </span>
          </Text>
          <SegmentedControl
            size="sm"
            aria-label={t("agent.memory.unplaced.view")}
            value={source ? "source" : "read"}
            onValueChange={(value) => setSource(value === "source")}
          >
            <SegmentedControlItem value="read">
              {t("agent.memory.unplaced.read")}
            </SegmentedControlItem>
            <SegmentedControlItem value="source">
              {t("agent.memory.unplaced.source")}
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <Heading
            level={2}
            size="title"
            id={titleId}
            ref={title}
            tabIndex={-1}
            className="wrap-anywhere outline-none"
          >
            {nameOf(file)}
          </Heading>
          {file.description === null ? null : (
            <Text variant="sub" className="wrap-anywhere">
              {shownPath(file.description)}
            </Text>
          )}
        </div>
        <Text className="flex items-start gap-2 text-(color:--werft-tone-caution-fg)">
          <EyeOff
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0"
            strokeWidth={1.5}
          />
          {t("agent.memory.unplaced.line")}
        </Text>
        <div className="flex flex-wrap items-center gap-2 border-b pb-4">
          {file.movable ? (
            <Button type="button" variant="outline" size="sm" onClick={onMove}>
              <FolderInput aria-hidden="true" />
              {t("agent.memory.unplaced.moveFile")}
            </Button>
          ) : (
            <Text variant="sub">{t("agent.memory.unplaced.notMovable")}</Text>
          )}
          <Button
            type="button"
            variant="danger"
            size="sm"
            className="ml-auto"
            onClick={onDelete}
          >
            <Trash2 aria-hidden="true" />
            {t("agent.memory.unplaced.deleteFile")}
          </Button>
        </div>
        <FileText agentId={agentId} file={file} source={source} />
      </article>
      <aside
        aria-label={t("agent.memory.unplaced.about")}
        className="flex min-w-0 flex-col gap-2 md:col-start-2 xl:col-start-3"
      >
        <h3 className="m-0 font-medium text-control leading-5">
          {t("agent.memory.unplaced.hearers")}
        </h3>
        <Text variant="sub" className="flex items-start gap-2">
          <CircleMinus
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0"
            strokeWidth={1.5}
          />
          {t("agent.memory.unplaced.hearersNone")}
        </Text>
        <Text variant="meta">{t("agent.memory.unplaced.seenBy")}</Text>
      </aside>
    </>
  );
}
