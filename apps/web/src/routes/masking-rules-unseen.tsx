import { unwrap } from "@werft-ai/client";
import type { MaskingRuleList } from "@werft-ai/contracts";
import { Button, ConfirmDialog, formatTableDateTime } from "@werft-ai/ui";
import { type RefObject, useEffect, useRef, useState } from "react";
import { useScreenWrite } from "../components/screen-write.ts";
import { useNotify } from "../components/toast.tsx";
import { type Translate, useI18n } from "../i18n/i18n.tsx";
import { maskingRulesKey, ruleRefusal } from "./masking-rules-data.ts";

const NAMED = 5;

function namesOf(t: Translate, rules: readonly { readonly name: string }[]) {
  const names = rules
    .slice(0, NAMED)
    .map(({ name }) => name)
    .join(", ");
  return rules.length > NAMED
    ? t("maskingRules.unseen.names", { names, count: rules.length - NAMED })
    : names;
}

/**
 * The company repository can no longer be seen: when it was last read, how to
 * have it read again, and the way to stop using the rules read then.
 */
export function UnseenRepository({
  repository,
  items,
  revision,
  panel,
}: Omit<MaskingRuleList, "repository"> & {
  readonly repository: NonNullable<MaskingRuleList["repository"]>;
  /** What stays on the page once this group is gone. */
  readonly panel: RefObject<HTMLElement | null>;
}) {
  const { t, locale } = useI18n();
  const notify = useNotify();
  const [asking, setAsking] = useState(false);
  // The button goes with the group, so the keyboard is given the next control.
  const deleted = useRef(false);
  useEffect(
    () => () => {
      if (deleted.current) panel.current?.querySelector("a")?.focus();
    },
    [panel],
  );
  const { full_name, rules, checked_at } = repository;
  const count = rules.length;
  const again = items.filter(({ overridden }) => overridden);
  const remove = useScreenWrite(
    (from, read: number) =>
      unwrap(
        from.DELETE("/v1/workspace/masking-repository", {
          params: { header: { "If-Match": String(read) } },
        }),
      ),
    {
      refusal: (_, error, role) =>
        error.code === "VERSION_MISMATCH"
          ? t("maskingRules.unseen.moved")
          : ruleRefusal(t, error, role).text,
      reread: (from) => [maskingRulesKey(from)],
      after: "settled",
    },
    {
      onDone: () => {
        deleted.current = true;
        setAsking(false);
        notify(t("maskingRules.deleted"));
      },
      onRefused: (text) => {
        setAsking(false);
        notify(text, { tone: "error" });
      },
    },
  );
  return (
    <div className="mt-2 flex flex-wrap items-center justify-end gap-x-6 gap-y-2 border-y py-2">
      <dl className="m-0 grid min-w-0 flex-[1_1_--spacing(65)] grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-description leading-5 md:grid-cols-[--spacing(60)_minmax(0,1fr)] md:gap-x-6">
        <dt className="text-muted-foreground">
          {t("maskingRules.unseen.lastRead")}
        </dt>
        <dd className="m-0">
          {formatTableDateTime(checked_at, locale, { now: Date.now() })}
        </dd>
        <dt className="text-muted-foreground">
          {t("maskingRules.unseen.readAgain")}
        </dt>
        <dd className="wrap-anywhere m-0">
          {t("maskingRules.unseen.readAgain.how", { repository: full_name })}
        </dd>
      </dl>
      <Button
        type="button"
        variant="danger"
        size="sm"
        onClick={() => setAsking(true)}
      >
        {count === 1
          ? t("maskingRules.unseen.deleteOne")
          : t("maskingRules.unseen.delete", { count })}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={(next) => {
          if (!remove.isPending) setAsking(next);
        }}
        title={
          count === 1
            ? t("maskingRules.unseen.titleOne", { repository: full_name })
            : t("maskingRules.unseen.title", { repository: full_name, count })
        }
        consequence={
          <>
            {[
              t("maskingRules.unseen.stops", { names: namesOf(t, rules) }),
              ...(again.length === 0
                ? []
                : [
                    t("maskingRules.unseen.again", {
                      names: namesOf(t, again),
                    }),
                  ]),
              t("maskingRules.unseen.returns"),
            ].map((line) => (
              <span key={line} className="wrap-anywhere block">
                {line}
              </span>
            ))}
          </>
        }
        tone="danger"
        busy={remove.isPending}
        confirmLabel={t("maskingRules.delete")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => remove.mutate(revision)}
      />
    </div>
  );
}
