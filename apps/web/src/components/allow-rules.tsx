import { Link } from "@tanstack/react-router";
import type { ApiError } from "@werft-ai/client";
import type { AutoModeAllowRule } from "@werft-ai/contracts";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FieldError,
  FieldLabel,
  focusBack,
  formatTableDateTime,
  MoreLink,
  RowLines,
  RowListItem,
  RowMenu,
  RowMenuItem,
  SettingRow,
  SettingsSection,
  Skeleton,
  Text,
  Textarea,
} from "@werft-ai/ui";
import { useId, useRef, useState } from "react";
import { refusalText, useHasPermission, useRole } from "../auth/guard.tsx";
import { AUTO_MODE_ALLOW_RULE_LIMITS } from "../auth/limits.ts";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import type { sectionTarget } from "../routes/section-target.ts";
import { FormDialog } from "../routes/settings-entries.tsx";
import { ceilingAbsent as absent } from "../routes/workspace-memory-ceiling.tsx";
import {
  type AllowRulePlace,
  useAllowRules,
  useDeleteAllowRule,
  useSaveAllowRule,
} from "./allow-rules-data.ts";
import { LoadFailure } from "./load-failure.tsx";
import { usePeopleNames } from "./people-names.ts";
import { useNotify } from "./toast.tsx";

/**
 * What auto mode takes for allowed, as owners wrote it. An agent's list shows
 * its workspace's rules first: they add up, and are changed where they were
 * written.
 */
export function AllowRules({
  place,
  section = {},
}: {
  readonly place: AllowRulePlace;
  readonly section?: Partial<ReturnType<typeof sectionTarget>>;
}) {
  const { t, locale } = useI18n();
  const notify = useNotify();
  const role = useRole();
  const owns = useHasPermission("workspace.manage");
  const { data, error, refetch } = useAllowRules(place);
  const names = usePeopleNames(data?.people);
  const save = useSaveAllowRule(place);
  const remove = useDeleteAllowRule(place);
  const [editing, setEditing] = useState<AutoModeAllowRule | "new" | null>(
    null,
  );
  const [reading, setReading] = useState<AutoModeAllowRule | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const adder = useRef<HTMLButtonElement>(null);
  const own = data?.own ?? [];
  const above = data?.above ?? [];
  // An api from before the rules answers 404 for their path.
  if (absent(error)) return null;

  const by = (rule: AutoModeAllowRule) =>
    t("allowRules.by", {
      name: names.get(rule.updated_by) ?? t("agentAdmins.unnamed"),
      at: formatTableDateTime(rule.updated_at, locale, { dateAlone: true }),
    });
  const refused = (error: ApiError) =>
    notify(refusalText(t, error, "workspace.manage", role), { tone: "error" });
  const deleteRule = (rule: AutoModeAllowRule) =>
    remove.mutate(rule, {
      onError: refused,
      onSuccess: () => {
        // Its row, and the menu in it, are gone.
        adder.current?.focus();
        const done = notify(
          <span className="flex items-center gap-4">
            {t("allowRules.deleted")}
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0"
              onClick={() => {
                done();
                adder.current?.focus();
                save.mutate(
                  { rule: null, text: rule.text },
                  {
                    onError: refused,
                    onSuccess: () => notify(t("allowRules.saved")),
                  },
                );
              }}
            >
              {t("allowRules.undo")}
            </Button>
          </span>,
          { press: true },
        );
      },
    });

  const row = (rule: AutoModeAllowRule, from: AllowRulePlace["kind"]) => {
    const workspaces = place.kind === "agent" && from === "workspace";
    const changes = owns && !workspaces;
    return (
      <RowListItem key={rule.id} className="flex-nowrap">
        <RowLines>
          <button
            type="button"
            className="line-clamp-1 cursor-pointer self-start text-left text-control wrap-anywhere hover:underline max-md:line-clamp-2"
            onClick={(event) => {
              setOpener(event.currentTarget);
              (changes ? setEditing : setReading)(rule);
            }}
          >
            {rule.text}
          </button>
          <Text as="span" variant="sub">
            {workspaces ? (
              <span className="md:hidden">{t("allowRules.workspace")} · </span>
            ) : null}
            {by(rule)}
          </Text>
        </RowLines>
        {workspaces ? (
          <Badge variant="gray" className="max-md:hidden">
            {t("allowRules.workspace")}
          </Badge>
        ) : changes ? (
          <RowMenu
            label={t("allowRules.menuOf", { name: rule.text.slice(0, 40) })}
            disabled={remove.isPending}
          >
            {(close) => (
              <>
                <RowMenuItem
                  onSelect={() => {
                    setOpener(close());
                    setEditing(rule);
                  }}
                >
                  {t("allowRules.edit")}
                </RowMenuItem>
                <RowMenuItem
                  tone="danger"
                  onSelect={() => {
                    close()?.focus();
                    deleteRule(rule);
                  }}
                >
                  {t("allowRules.delete")}
                </RowMenuItem>
              </>
            )}
          </RowMenu>
        ) : null}
      </RowListItem>
    );
  };

  const what: MessageKey =
    place.kind === "workspace"
      ? "allowRules.whatAll"
      : data?.applies === false
        ? "allowRules.otherModel"
        : "allowRules.what";
  return (
    <>
      <SettingsSection
        {...section}
        title={t("allowRules.title")}
        description={owns ? t(what) : `${t(what)} ${t("allowRules.ownerOnly")}`}
        actions={
          owns && data ? (
            <Button
              ref={adder}
              type="button"
              variant="outline"
              onClick={(event) => {
                setOpener(event.currentTarget);
                setEditing("new");
              }}
            >
              {t("allowRules.add")}
            </Button>
          ) : undefined
        }
        rows={
          error && !data ? undefined : !data ? (
            <SettingRow title={<Skeleton decorative className="h-5 w-48" />} />
          ) : above.length + own.length === 0 ? (
            <RowListItem>
              <RowLines>
                <span className="font-medium text-control">
                  {t("allowRules.none")}
                </span>
                {owns ? (
                  <Text as="span" variant="sub">
                    {t("allowRules.noneHint", {
                      example: t("allowRules.example"),
                    })}
                  </Text>
                ) : null}
              </RowLines>
            </RowListItem>
          ) : (
            <>
              {above.map((rule) => row(rule, "workspace"))}
              {own.map((rule) => row(rule, place.kind))}
            </>
          )
        }
      >
        {error ? (
          <LoadFailure
            error={error}
            kept={data !== undefined}
            onRetry={() => void refetch()}
          />
        ) : null}
      </SettingsSection>
      {editing ? (
        <AllowRuleForm
          key={editing === "new" ? "new" : editing.id}
          place={place.kind}
          rule={editing === "new" ? null : editing}
          others={own.filter((rule) => rule !== editing)}
          opener={opener}
          onClose={() => setEditing(null)}
          save={save}
        />
      ) : null}
      {reading ? (
        <Dialog open onOpenChange={(open) => !open && setReading(null)}>
          <DialogContent
            className="max-h-[calc(100dvh-var(--werft-space-8))] overflow-y-auto"
            onCloseAutoFocus={focusBack(opener)}
          >
            <DialogHeader>
              <DialogTitle>{t("allowRules.title")}</DialogTitle>
              <DialogDescription>
                {above.includes(reading)
                  ? `${t("allowRules.workspace")} · `
                  : null}
                {by(reading)}
              </DialogDescription>
            </DialogHeader>
            <Text className="whitespace-pre-wrap wrap-anywhere">
              {reading.text}
            </Text>
            <DialogFooter>
              {owns && above.includes(reading) ? (
                <MoreLink asChild size="control" arrow>
                  <Link to="/settings/workspace" hash="allow-rules">
                    {t("allowRules.toWorkspace")}
                  </Link>
                </MoreLink>
              ) : null}
              <Button
                type="button"
                variant="outline"
                onClick={() => setReading(null)}
              >
                {t("allowRules.close")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

function AllowRuleForm({
  place,
  rule,
  others,
  opener,
  onClose,
  save,
}: {
  readonly place: AllowRulePlace["kind"];
  /** The one to change; null for a new one. */
  readonly rule: AutoModeAllowRule | null;
  readonly others: readonly AutoModeAllowRule[];
  readonly opener: HTMLElement | null;
  readonly onClose: () => void;
  readonly save: ReturnType<typeof useSaveAllowRule>;
}) {
  const { t, locale } = useI18n();
  const role = useRole();
  const notify = useNotify();
  const id = useId();
  const [typed, setTyped] = useState(rule?.text ?? "");
  const [refused, setRefused] = useState<ApiError | null>(null);
  const text = typed.trim();
  const limits = AUTO_MODE_ALLOW_RULE_LIMITS;
  const number = (value: number) => value.toLocaleString(locale);
  const left = Math.max(
    0,
    limits.total - others.reduce((sum, { text }) => sum + text.length, 0),
  );
  const max = Math.min(limits.rule, left);
  const over = text.length - max;
  const many = others.length + 1 - limits.count;
  const problem =
    many > 0
      ? t("allowRules.tooMany", {
          max: number(limits.count),
          over: number(many),
        })
      : over > 0
        ? t(
            left < limits.rule ? "allowRules.tooLongAll" : "allowRules.tooLong",
            {
              total: number(limits.total),
              max: number(max),
              over: number(over),
            },
          )
        : null;
  return (
    <FormDialog
      open
      opener={opener}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pending={save.isPending}
      title={t(
        rule
          ? "allowRules.editTitle"
          : place === "workspace"
            ? "allowRules.addAll"
            : "allowRules.addOne",
      )}
      description={t("allowRules.how", { example: t("allowRules.example") })}
      error={refused && refusalText(t, refused, "workspace.manage", role)}
      submitLabel={t(rule ? "allowRules.save" : "allowRules.add")}
      pendingLabel={t("allowRules.saving")}
      blocked={problem !== null || text === "" || text === rule?.text}
      onSubmit={() => {
        setRefused(null);
        save.mutate(
          { rule, text },
          {
            onError: setRefused,
            onSuccess: () => {
              onClose();
              notify(t("allowRules.saved"));
            },
          },
        );
      }}
    >
      <div className="flex min-w-0 flex-col gap-2">
        <FieldLabel htmlFor={`${id}-text`} className="sr-only">
          {t("allowRules.field")}
        </FieldLabel>
        <Textarea
          id={`${id}-text`}
          rows={4}
          className="max-h-60"
          value={typed}
          onChange={(event) => setTyped(event.currentTarget.value)}
          aria-invalid={problem !== null || undefined}
          aria-describedby={`${id}-warn${problem ? ` ${id}-over` : ""}`}
        />
        {problem ? <FieldError id={`${id}-over`}>{problem}</FieldError> : null}
        <Text id={`${id}-warn`} variant="sub">
          {t("allowRules.warn")}
        </Text>
      </div>
    </FormDialog>
  );
}
