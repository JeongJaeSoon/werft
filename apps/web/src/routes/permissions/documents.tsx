import { useMutation } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Field,
  FieldError,
  FieldLabel,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Textarea,
} from "@werft-ai/ui";
import { useState } from "react";
import { useI18n } from "../../i18n/i18n.tsx";
import { FormDialog } from "../settings-entries.tsx";
import { failureText } from "./names.tsx";

/** Fills in a whole policy to review; choosing a file only fills in its text. */
export function ImportDialog({
  open,
  onOpenChange,
  opener,
  text,
  onText,
  pending,
  error,
  onReview,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly opener: HTMLElement | null;
  readonly text: string;
  readonly onText: (text: string) => void;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onReview: () => void;
}) {
  const { t } = useI18n();
  const [unreadable, setUnreadable] = useState(false);
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      opener={opener}
      pending={pending}
      title={t("permissions.import")}
      description={t("permissions.replace")}
      error={error}
      submitLabel={t("permissions.review")}
      pendingLabel={t("permissions.reviewing")}
      blocked={!text.trim()}
      onSubmit={onReview}
    >
      <Field>
        <FieldLabel>{t("permissions.file")}</FieldLabel>
        <Input
          type="file"
          accept=".json,.yaml,.yml"
          disabled={pending}
          onChange={async (event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            setUnreadable(false);
            try {
              onText(await file.text());
            } catch {
              setUnreadable(true);
            }
          }}
        />
        {unreadable ? (
          <FieldError>{t("permissions.unreadable")}</FieldError>
        ) : null}
      </Field>
      <Field>
        <FieldLabel>{t("permissions.document")}</FieldLabel>
        <Textarea
          rows={12}
          spellCheck={false}
          className="font-mono"
          value={text}
          disabled={pending}
          onChange={(event) => onText(event.target.value)}
        />
      </Field>
    </FormDialog>
  );
}

const FORMATS = ["json", "yaml"] as const;
type Format = (typeof FORMATS)[number];

/** Downloads the saved policy as one file. */
export function ExportDialog({
  open,
  onOpenChange,
  opener,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly opener: HTMLElement | null;
}) {
  const { client } = useWerft();
  const { t } = useI18n();
  const [format, setFormat] = useState<Format>("json");
  const download = useMutation({
    mutationFn: (format: Format) =>
      unwrap(
        client.GET("/v1/workspace/permissions/export", {
          params: { query: { format } },
        }),
      ),
    onSuccess: ({ document: text }, format) => {
      const url = URL.createObjectURL(
        new Blob([text], { type: `application/${format}` }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `permissions.${format}`;
      link.click();
      URL.revokeObjectURL(url);
      onOpenChange(false);
    },
  });
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        download.reset();
        onOpenChange(next);
      }}
      opener={opener}
      pending={download.isPending}
      title={t("permissions.export")}
      description={t("permissions.exportHint")}
      error={download.error ? failureText(t, download.error) : null}
      submitLabel={t("permissions.download")}
      pendingLabel={t("permissions.downloading")}
      onSubmit={() => download.mutate(format)}
    >
      <SegmentedControl
        aria-label={t("permissions.format")}
        value={format}
        onValueChange={(next) => setFormat(next === "yaml" ? "yaml" : "json")}
      >
        {FORMATS.map((id) => (
          <SegmentedControlItem key={id} value={id}>
            {id.toUpperCase()}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </FormDialog>
  );
}
