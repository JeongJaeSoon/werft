import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type { MaskingRule, MaskingRuleInput } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  buttonVariants,
  Code,
  ConfirmDialog,
  Field,
  FieldError,
  FieldLabel,
  FormActions,
  formatTableDateTime,
  Input,
  Link,
  StatusText,
  Switch,
  Text,
} from "@werft-ai/ui";
import { ArrowLeft } from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { useRole } from "../auth/guard.tsx";
import { useScreenWrite } from "../components/screen-write.ts";
import { useNotify } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import {
  changedFields,
  maskingPreviewQuery,
  maskingRulesKey,
  maskingRulesQuery,
  type OpenRule,
  type RuleLink,
  regexLike,
  ruleRefusal,
  type TriedRule,
} from "./masking-rules-data.ts";

/** How long the typing rests before the last week is searched. */
const TYPED_MS = 400;

const ROW =
  "grid gap-2 border-b p-4 last:border-b-0 md:grid-cols-[160px_minmax(0,1fr)] md:gap-6";
const LABEL = "md:pt-1.5";
const BOX = "flex min-w-0 flex-col gap-1.5 [&_input]:max-w-[480px]";

type Problems = {
  readonly name?: ReactNode;
  readonly regex?: ReactNode;
  readonly form?: string;
};

/** What happened to the rule while its form was open. */
type Meanwhile =
  | "deleted"
  | {
      readonly person: string | null;
      readonly fields: ReturnType<typeof changedFields>;
    };

function Refused({
  text,
  said,
}: {
  readonly text: string;
  readonly said: readonly string[];
}) {
  return (
    <>
      {text}
      {said.map((line) => (
        <Code key={line} className="wrap-anywhere mt-1 block">
          {line}
        </Code>
      ))}
    </>
  );
}

export function MaskingRuleForm({
  open,
  rules,
  RuleLink,
  onLeave,
}: {
  readonly open: NonNullable<OpenRule>;
  readonly rules: readonly MaskingRule[];
  readonly RuleLink: RuleLink;
  readonly onLeave: () => void;
}) {
  const { t } = useI18n();
  // The rule as it was opened: a refresh behind the form changes neither what
  // is typed nor the revision the save is held to.
  const [opened] = useState(() => rules.find(({ id }) => id === open) ?? null);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Link asChild className="w-fit max-md:hidden">
        <RuleLink
          rule={null}
          className="inline-flex min-h-8 items-center gap-1.5 text-muted-foreground"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.5} className="size-4" />
          {t("maskingRules.title")}
        </RuleLink>
      </Link>
      <h2 className="m-0 font-semibold text-part tracking-[-0.01em]">
        {t(open === "add" ? "maskingRules.add" : "maskingRules.edit")}
      </h2>
      {open !== "add" && opened === null ? (
        <Text role="status">{t("maskingRules.missing")}</Text>
      ) : (
        <RuleFields
          opened={opened}
          rules={rules}
          RuleLink={RuleLink}
          onLeave={onLeave}
        />
      )}
    </div>
  );
}

function RuleFields({
  opened,
  rules,
  RuleLink,
  onLeave,
}: {
  /** Null for a new rule. */
  readonly opened: MaskingRule | null;
  readonly rules: readonly MaskingRule[];
  readonly RuleLink: RuleLink;
  readonly onLeave: () => void;
}) {
  const { t } = useI18n();
  const notify = useNotify();
  const role = useRole();
  const { client } = useWerft();
  const cache = useQueryClient();
  /** The rule a save replaces, as last read here. */
  const [base, setBase] = useState(opened);
  const [name, setName] = useState(opened?.name ?? "");
  const [example, setExample] = useState("");
  const [regex, setRegex] = useState(opened?.regex ?? "");
  /** The pattern follows the example until somebody writes it. */
  const [written, setWritten] = useState(opened !== null);
  const [blocksPush, setBlocksPush] = useState(opened?.blocks_push ?? false);
  const [problems, setProblems] = useState<Problems>({});
  const [meanwhile, setMeanwhile] = useState<Meanwhile | null>(null);
  const [deleting, setDeleting] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const regexInput = useRef<HTMLInputElement>(null);

  const preview = usePreview(
    regex === "" || regex === base?.regex
      ? null
      : {
          regex,
          blocks_push: blocksPush,
          ...(example.trim() === "" ? {} : { example: example.trim() }),
        },
  );
  const untried =
    preview.error === null ? null : ruleRefusal(t, preview.error, role);

  /** Tells what the other person changed, and holds the next save to that. */
  async function tellMeanwhile(from: MaskingRule) {
    const { items } = await cache.fetchQuery({
      ...maskingRulesQuery(client),
      staleTime: 0,
    });
    const now = items.find(({ id }) => id === from.id) ?? null;
    setBase(now);
    setMeanwhile(
      now === null
        ? "deleted"
        : {
            person: now.updated_by?.display_name ?? null,
            fields: changedFields(t, from, now),
          },
    );
  }

  function refused(error: ApiError) {
    setDeleting(false);
    const { field, text, said } = ruleRefusal(t, error, role);
    if (
      base !== null &&
      (error.code === "VERSION_MISMATCH" || error.code === "NOT_FOUND")
    ) {
      // Without the list there is nothing to tell but the refusal itself.
      tellMeanwhile(base).catch(() => setProblems({ form: text }));
      return;
    }
    if (field === null) return setProblems({ form: text });
    setProblems({ [field]: <Refused text={text} said={said} /> });
    (field === "name" ? nameInput : regexInput).current?.focus();
  }

  const writing = {
    refusal: (_: unknown, error: ApiError) => ruleRefusal(t, error, role).text,
    reread: (from: ApiClient) => [maskingRulesKey(from)],
    after: "settled",
  } as const;
  const save = useScreenWrite(
    (to, rule: MaskingRuleInput) =>
      base === null
        ? unwrap(to.POST("/v1/workspace/masking-rules", { body: rule }))
        : unwrap(
            to.PUT("/v1/workspace/masking-rules/{id}", {
              params: {
                path: { id: base.id },
                header: { "If-Match": String(base.revision) },
              },
              body: rule,
            }),
          ),
    writing,
    {
      onDone: () => {
        notify(t("maskingRules.saved"));
        onLeave();
      },
      onRefused: (_, error) => refused(error),
    },
  );
  const remove = useScreenWrite(
    (from, rule: MaskingRule) =>
      unwrap(
        from.DELETE("/v1/workspace/masking-rules/{id}", {
          params: {
            path: { id: rule.id },
            header: { "If-Match": String(rule.revision) },
          },
        }),
      ),
    writing,
    {
      onDone: () => {
        notify(t("maskingRules.deleted"));
        onLeave();
      },
      onRefused: (_, error) => refused(error),
    },
  );
  const pending = save.isPending || remove.isPending;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const called = name.trim();
    const wrongName =
      called === ""
        ? t("maskingRules.error.name")
        : rules.some((rule) => rule.id !== base?.id && rule.name === called)
          ? t("maskingRules.error.taken")
          : null;
    if (wrongName !== null) {
      setProblems({ name: wrongName });
      nameInput.current?.focus();
      return;
    }
    if (regex === "") {
      setProblems({ regex: t("maskingRules.error.regex") });
      regexInput.current?.focus();
      return;
    }
    setProblems({});
    save.mutate({ name: called, regex, blocks_push: blocksPush });
  }

  const input = {
    type: "text",
    autoComplete: "off",
    spellCheck: false,
  } as const;
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      {meanwhile === null ? null : <MeanwhileNote what={meanwhile} />}
      <div className="rounded-card bg-card shadow-card">
        <Field className={ROW}>
          <FieldLabel className={LABEL}>{t("maskingRules.name")}</FieldLabel>
          <div className={BOX}>
            <Input
              {...input}
              ref={nameInput}
              aria-required
              maxLength={100}
              placeholder={t("maskingRules.name.example")}
              value={name}
              onChange={(event) => {
                setName(event.currentTarget.value);
                setProblems(({ name: _, ...others }) => others);
              }}
            />
            <FieldError>{problems.name}</FieldError>
          </div>
        </Field>
        <Field className={ROW}>
          <FieldLabel className={LABEL}>{t("maskingRules.example")}</FieldLabel>
          <div className={BOX}>
            <Input
              {...input}
              className="font-mono"
              placeholder={opened === null ? "KR-88120345" : undefined}
              value={example}
              onChange={(event) => {
                setExample(event.currentTarget.value);
                if (written) return;
                setRegex(regexLike(event.currentTarget.value));
                setProblems(({ regex: _, ...others }) => others);
              }}
            />
            <FieldError>
              {preview.data?.covers_example === false
                ? t("maskingRules.error.notCovered")
                : null}
            </FieldError>
          </div>
        </Field>
        <Field className={ROW}>
          <FieldLabel className={LABEL}>{t("maskingRules.regex")}</FieldLabel>
          <div className={BOX}>
            <Input
              {...input}
              ref={regexInput}
              aria-required
              className="font-mono"
              value={regex}
              onChange={(event) => {
                setRegex(event.currentTarget.value);
                setWritten(event.currentTarget.value !== "");
                setProblems(({ regex: _, ...others }) => others);
              }}
            />
            <FieldError>
              {problems.regex ??
                (untried?.field === "regex" ? (
                  <Refused text={untried.text} said={untried.said} />
                ) : null)}
            </FieldError>
          </div>
        </Field>
        <Field
          className={`${ROW} max-md:grid-cols-[minmax(0,1fr)_max-content] max-md:items-center`}
        >
          <FieldLabel>{t("maskingRules.blocksPush")}</FieldLabel>
          {/* A field stretches its own children. */}
          <div className="flex">
            <Switch checked={blocksPush} onCheckedChange={setBlocksPush} />
          </div>
        </Field>
        {!preview.shown || untried?.field === "regex" ? null : (
          <div className={ROW}>
            <Text as="span" weight="medium">
              {t("maskingRules.week")}
            </Text>
            <div aria-live="polite" className="min-w-0">
              <LastWeek preview={preview} />
            </div>
          </div>
        )}
      </div>
      <FieldError>{problems.form}</FieldError>
      <FormActions>
        {base === null ? null : (
          <Button
            type="button"
            variant="danger"
            className="mr-auto"
            aria-disabled={pending || undefined}
            onClick={() => {
              if (!pending) setDeleting(true);
            }}
          >
            {t("maskingRules.delete")}
          </Button>
        )}
        <RuleLink
          rule={null}
          className={buttonVariants({ variant: "outline" })}
        >
          {t("common.cancel")}
        </RuleLink>
        <Button type="submit" aria-disabled={pending || undefined}>
          {t(save.isPending ? "maskingRules.saving" : "maskingRules.save")}
        </Button>
      </FormActions>
      {base === null ? null : (
        <ConfirmDialog
          open={deleting}
          onOpenChange={(next) => {
            if (!pending) setDeleting(next);
          }}
          title={t("maskingRules.delete.title", { name: base.name })}
          consequence={t("maskingRules.delete.consequence")}
          tone="danger"
          busy={remove.isPending}
          confirmLabel={t("maskingRules.delete")}
          cancelLabel={t("common.cancel")}
          onConfirm={() => remove.mutate(base)}
        />
      )}
    </form>
  );
}

function MeanwhileNote({ what }: { readonly what: Meanwhile }) {
  const { t } = useI18n();
  if (what === "deleted")
    return (
      <Alert variant="amber" role="alert">
        <AlertDescription>{t("maskingRules.gone")}</AlertDescription>
      </Alert>
    );
  return (
    <Alert variant="amber" role="alert">
      <AlertTitle>
        {what.person === null
          ? t("maskingRules.changed.someone")
          : t("maskingRules.changed", { person: what.person })}
      </AlertTitle>
      <AlertDescription>
        {t("maskingRules.changed.again")}
        <dl className="m-0 mt-2 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1">
          {what.fields.map(({ label, value }) => (
            <div key={label} className="contents">
              <dt>{label}</dt>
              <dd className="wrap-anywhere m-0">{value}</dd>
            </div>
          ))}
        </dl>
      </AlertDescription>
    </Alert>
  );
}

/** The preview of what is typed, asked once the typing rests. */
function usePreview(wanted: TriedRule | null) {
  const { client } = useWerft();
  const key = JSON.stringify(wanted);
  const [asked, setAsked] = useState<string>("null");
  useEffect(() => {
    const timer = setTimeout(() => setAsked(key), TYPED_MS);
    return () => clearTimeout(timer);
  }, [key]);
  const settled = asked === key;
  const { data, error, refetch } = useQuery(
    maskingPreviewQuery(client, settled ? wanted : null),
  );
  return {
    shown: wanted !== null,
    // Never of what was typed before.
    data: settled ? data : undefined,
    error: settled ? (error as ApiError | null) : null,
    again: () => void refetch(),
  };
}

function LastWeek({
  preview: { data, error, again },
}: {
  readonly preview: ReturnType<typeof usePreview>;
}) {
  const { t, locale } = useI18n();
  if (error !== null)
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Text variant="sub">{t("maskingRules.week.failed")}</Text>
        <Button type="button" variant="outline" size="sm" onClick={again}>
          {t("common.retry")}
        </Button>
      </div>
    );
  if (data === undefined)
    return <Text variant="sub">{t("maskingRules.week.looking")}</Text>;
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Text as="span" weight="medium" numeric>
          {t("maskingRules.week.matched", {
            count: new Intl.NumberFormat(locale).format(data.matched),
          })}
        </Text>
        {data.too_wide ? (
          <StatusText status="wait">
            {t("maskingRules.week.tooWide")}
          </StatusText>
        ) : null}
      </div>
      {data.complete ? null : (
        <Text variant="sub">
          {t("maskingRules.week.partly", {
            since: formatTableDateTime(data.since, locale, { now: Date.now() }),
          })}
        </Text>
      )}
      {data.hits.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
          {data.hits.map(({ parts }, hit) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: two texts may be the same, and none is told apart
              key={hit}
              className="wrap-anywhere whitespace-pre-wrap text-control leading-5"
            >
              {parts.map(({ text, masked }, at) =>
                masked ? (
                  <mark
                    // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text in order
                    key={at}
                    className="bg-(--werft-tone-attention-bg) font-medium text-(--werft-tone-attention-fg)"
                  >
                    {text}
                  </mark>
                ) : (
                  text
                ),
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
