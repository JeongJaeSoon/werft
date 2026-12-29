import { useQuery } from "@tanstack/react-query";
import type { MaskingRepository, MaskingRuleList } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  buttonVariants,
  Code,
  cn,
  GitHubMark,
  Link,
  PHONE_QUERY,
  SearchInput,
  Skeleton,
  StatusText,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Plus,
} from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { LoadFailure } from "../components/load-failure.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { MaskingRuleForm } from "./masking-rule-form.tsx";
import {
  maskingRulesQuery,
  type OpenRule,
  type RuleLink,
  ruleFileUrl,
} from "./masking-rules-data.ts";
import { UnseenRepository } from "./masking-rules-unseen.tsx";

/** A group longer than this is turned a page at a time, and can be searched. */
const LONG = 10;
const PHONE_PAGE = 5;

const ROW = "grid gap-x-6 gap-y-0.5 md:grid-cols-[--spacing(60)_minmax(0,1fr)]";

/**
 * What is masked for the whole workspace, in the order it wins: the company
 * repository's file, the rules added here, and what Werft always masks.
 */
export function MaskingRules({
  open,
  RuleLink,
  onLeave,
}: {
  readonly open: OpenRule;
  readonly RuleLink: RuleLink;
  /** Back to the list, from a form that is done. */
  readonly onLeave: () => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const listed = useQuery(maskingRulesQuery(client));
  if (listed.isPending)
    return <Skeleton width="60%" label={t("status.loading.title")} />;
  // A form that is open keeps what was typed when a later read fails.
  if (listed.data === undefined)
    return (
      <LoadFailure error={listed.error} onRetry={() => void listed.refetch()} />
    );
  if (open === null)
    return <RuleGroups listed={listed.data} RuleLink={RuleLink} />;
  return (
    <MaskingRuleForm
      key={open}
      open={open}
      rules={listed.data.items}
      RuleLink={RuleLink}
      onLeave={onLeave}
    />
  );
}

const found = <R extends { readonly name: string; readonly regex: string }>(
  rules: readonly R[],
  term: string,
) =>
  term === ""
    ? rules
    : rules.filter(({ name, regex }) =>
        `${name} ${regex}`.toLowerCase().includes(term.toLowerCase()),
      );

function RuleGroups({
  listed,
  RuleLink,
}: {
  readonly listed: MaskingRuleList;
  readonly RuleLink: RuleLink;
}) {
  const { t } = useI18n();
  const { items: rules, repository } = listed;
  const [term, setTerm] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const inFile = repository?.rules ?? [];
  const wanted = term.trim();
  const fileFound = found(inFile, wanted);
  const mineFound = found(rules, wanted);
  const unseen = repository?.state === "unreachable";
  const showsFile =
    repository !== null &&
    (wanted === ""
      ? inFile.length > 0 || repository.state === "invalid"
      : fileFound.length > 0);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {inFile.length > LONG || rules.length > LONG ? (
        <div className="flex">
          <SearchInput
            type="search"
            aria-label={t("maskingRules.search")}
            placeholder={t("maskingRules.search")}
            autoComplete="off"
            spellCheck={false}
            value={term}
            onChange={(event) => setTerm(event.currentTarget.value)}
          />
        </div>
      ) : null}
      <div
        ref={panel}
        className="min-w-0 divide-y rounded-card bg-card shadow-card"
      >
        {showsFile ? (
          <RuleGroup
            // A search starts each group at its first page again.
            key={`file ${wanted}`}
            title={
              unseen ? (
                <span className="inline-flex min-w-0 items-center gap-1">
                  <GitHubMark className="me-1 size-4 flex-none" />
                  <span className="wrap-anywhere">{repository.full_name}</span>
                </span>
              ) : (
                <Link
                  href={ruleFileUrl(repository)}
                  target="_blank"
                  newTabLabel={t("shell.docsNewTab")}
                  className="inline-flex min-w-0 items-center gap-1 font-semibold text-foreground"
                >
                  <GitHubMark className="me-1 size-4 flex-none" />
                  <span className="wrap-anywhere">{repository.full_name}</span>
                  <ExternalLink
                    aria-hidden="true"
                    strokeWidth={1.5}
                    className="size-3.5 flex-none text-muted-foreground"
                  />
                </Link>
              )
            }
            status={
              unseen ? (
                <Problem
                  status="wait"
                  words={t("maskingRules.file.unreachable")}
                >
                  <UnseenRepository
                    {...listed}
                    repository={repository}
                    panel={panel}
                  />
                </Problem>
              ) : repository.state === "invalid" ? (
                <FileProblem repository={repository} />
              ) : null
            }
            rows={fileFound.map((rule) => (
              <RuleRow key={rule.name} name={rule.name}>
                <Pattern regex={rule.regex} />
              </RuleRow>
            ))}
          />
        ) : null}
        {wanted === "" || mineFound.length > 0 ? (
          <RuleGroup
            key={`mine ${wanted}`}
            title={t("maskingRules.mine")}
            action={
              wanted === "" ? (
                <RuleLink
                  rule="add"
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  <Plus aria-hidden="true" />
                  {t("maskingRules.add")}
                </RuleLink>
              ) : null
            }
            rows={mineFound.map((rule) => (
              <RuleRow
                key={rule.id}
                name={
                  <Link asChild variant="table">
                    <RuleLink rule={rule.id}>
                      {rule.overridden ? (
                        // On a child: the link's own no-underline wins on it.
                        <span className="text-muted-foreground line-through">
                          {rule.name}
                        </span>
                      ) : (
                        rule.name
                      )}
                    </RuleLink>
                  </Link>
                }
              >
                {rule.overridden && repository !== null ? (
                  <Text as="span" variant="sub">
                    {t("maskingRules.overridden", {
                      repository: repository.full_name,
                    })}
                  </Text>
                ) : (
                  <Pattern regex={rule.regex} />
                )}
              </RuleRow>
            ))}
          />
        ) : null}
        {wanted === "" ? (
          <section
            aria-label={t("maskingRules.always")}
            className={cn(
              ROW,
              "min-h-14 items-center px-4 py-3 max-md:grid-cols-[max-content_1fr]",
            )}
          >
            <h2 className="m-0 font-semibold text-control leading-5">
              {t("maskingRules.always")}
            </h2>
            <span className="text-control leading-5">
              {t("maskingRules.always.what")}
            </span>
          </section>
        ) : null}
        {wanted !== "" && fileFound.length + mineFound.length === 0 ? (
          <Text role="status" variant="sub" className="px-4 py-6 text-center">
            {t("maskingRules.noMatch")}
          </Text>
        ) : null}
      </div>
    </div>
  );
}

const Pattern = ({ regex }: { readonly regex: string }) => (
  <Code className="wrap-anywhere text-muted-foreground leading-5">{regex}</Code>
);

function RuleRow({
  name,
  children,
}: {
  readonly name: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <li className={cn(ROW, "items-baseline py-1.5")}>
      <span className="wrap-anywhere min-w-0 text-control leading-5">
        {name}
      </span>
      {children}
    </li>
  );
}

/** One place rules come from; a long one is turned from its own header, so the next stays near. */
function RuleGroup({
  title,
  status = null,
  action = null,
  rows,
}: {
  readonly title: ReactNode;
  readonly status?: ReactNode;
  readonly action?: ReactNode;
  readonly rows: readonly ReactNode[];
}) {
  const titleId = useId();
  const phone = useMediaQuery(PHONE_QUERY, false);
  const [from, setFrom] = useState(0);
  const long = rows.length > LONG;
  const perPage = !long ? rows.length : phone ? PHONE_PAGE : LONG;
  // The list may have become shorter since it was turned.
  const start =
    from < rows.length
      ? from
      : Math.floor(Math.max(0, rows.length - 1) / perPage || 0) * perPage;
  return (
    <section aria-labelledby={titleId} className="min-w-0 px-4 py-3">
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
        <h2
          id={titleId}
          className="m-0 min-w-0 flex-1 font-semibold text-control leading-5"
        >
          {title}
        </h2>
        {status}
        {action}
        {long ? (
          <Turn
            start={start}
            end={Math.min(rows.length, start + perPage)}
            total={rows.length}
            perPage={perPage}
            onTurn={setFrom}
          />
        ) : null}
      </div>
      {rows.length > 0 ? (
        <ul aria-labelledby={titleId} className="m-0 mt-1 list-none p-0">
          {rows.slice(start, start + perPage)}
        </ul>
      ) : null}
    </section>
  );
}

function Turn({
  start,
  end,
  total,
  perPage,
  onTurn,
}: {
  readonly start: number;
  readonly end: number;
  readonly total: number;
  readonly perPage: number;
  readonly onTurn: (from: number) => void;
}) {
  const { t, locale } = useI18n();
  const number = new Intl.NumberFormat(locale);
  // aria-disabled at the ends: the keyboard stays on the button.
  const step = (label: string, to: number | null, icon: ReactNode) => (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className="aria-disabled:opacity-35"
      aria-label={label}
      aria-disabled={to === null || undefined}
      onClick={() => to !== null && onTurn(to)}
    >
      {icon}
    </Button>
  );
  return (
    <div className="flex items-center gap-0.5 max-md:order-last max-md:w-full">
      <Text
        as="span"
        role="status"
        variant="sub"
        numeric
        className="px-1 max-md:me-auto max-md:px-0"
      >
        {`${number.format(start + 1)}–${number.format(end)} / ${number.format(total)}`}
      </Text>
      {step(
        t("maskingRules.previous"),
        start > 0 ? Math.max(0, start - perPage) : null,
        <ChevronLeft aria-hidden="true" />,
      )}
      {step(
        t("maskingRules.next"),
        end < total ? start + perPage : null,
        <ChevronRight aria-hidden="true" />,
      )}
    </div>
  );
}

/** Why the rules in use are not the repository's of now; unfolded, the rest. */
function Problem({
  status,
  words,
  children,
}: {
  readonly status: "failed" | "wait";
  readonly words: string;
  readonly children: ReactNode;
}) {
  return (
    <details className="group min-w-0 open:order-last open:w-full max-md:order-last max-md:w-full">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-control [&::-webkit-details-marker]:hidden">
        <StatusText status={status} className="whitespace-normal">
          {words}
        </StatusText>
        <ChevronDown
          aria-hidden="true"
          strokeWidth={1.5}
          className="size-3.5 group-open:rotate-180"
        />
      </summary>
      {children}
    </details>
  );
}

function FileProblem({
  repository: { commit, issues },
}: {
  readonly repository: MaskingRepository;
}) {
  const { t } = useI18n();
  return (
    <Problem
      status="failed"
      words={t(
        commit === null
          ? "maskingRules.file.invalid.none"
          : "maskingRules.file.invalid",
      )}
    >
      <dl className="m-0 mt-2 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 border-y py-2 text-description leading-5 md:grid-cols-[--spacing(60)_minmax(0,1fr)] md:gap-x-6">
        {issues.map(({ line, message }) => (
          <div key={`${line} ${message}`} className="contents">
            <dt className="text-muted-foreground">
              {line === null
                ? t("maskingRules.file.whole")
                : t("maskingRules.file.line", { line })}
            </dt>
            <dd className="wrap-anywhere m-0">{message}</dd>
          </div>
        ))}
      </dl>
    </Problem>
  );
}
