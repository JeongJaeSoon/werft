import Link from "fumadocs-core/link";
import { ArrowRight, X } from "lucide-react";
import { Fragment, type ReactNode, type Ref } from "react";
import type { Locale } from "@/lib/i18n";
import { GROUPS, groupOf, WIRES, wiresOf } from "@/lib/picture/map";
import { type Guide, type PartId, partOf } from "@/lib/picture/parts";
import { type ViewId, viewOf } from "@/lib/picture/views";
import { COMPARE, DOCKER_NOTICE, WORDS } from "@/lib/picture/words";
import { Art } from "./art";
import { Levels } from "./levels";
import { Arrow, codeOf, Words } from "./parts";

/** The page a part leads to: its address and what the page calls itself. */
export type Pages = Partial<Record<PartId, { href: string; title: ReactNode }>>;

export interface Spot {
  view: ViewId;
  part?: PartId;
  step?: number;
}

/** What stands beside the map: the picked part, or the view and its steps. */
export function Panel({
  lang,
  pages,
  spot,
  go,
  ref,
}: {
  lang: Locale;
  pages: Pages;
  spot: Spot;
  go: (spot: Spot, pressed?: HTMLElement) => void;
  ref: Ref<HTMLElement>;
}) {
  const { view, part } = spot;
  const toPart = (id: PartId) => go({ view, part: id });
  return (
    <article className="pic-panel" tabIndex={-1} ref={ref}>
      {part ? (
        <PartDetail
          id={part}
          lang={lang}
          page={pages[part]}
          onPart={toPart}
          onBack={() => go({ view })}
        />
      ) : (
        <ViewSteps lang={lang} spot={spot} go={go} onPart={toPart} />
      )}
    </article>
  );
}

function ViewSteps({
  lang,
  spot,
  go,
  onPart,
}: {
  lang: Locale;
  spot: Spot;
  go: (spot: Spot, pressed?: HTMLElement) => void;
  onPart: (id: PartId) => void;
}) {
  const view = viewOf(spot.view);
  return (
    <>
      <div className="pic-row">
        {(view.ordered ? WORDS.order : WORDS.layout)[lang]}
      </div>
      <h3 className="pic-name">{view.name[lang]}</h3>
      <p>{view.lead[lang]}</p>
      <div className="pic-steps" data-ordered={view.ordered}>
        {view.steps.map(({ title, text }, index) => (
          <Fragment key={title.en}>
            <button
              type="button"
              aria-pressed={spot.step === index}
              onClick={(event) =>
                go(
                  {
                    view: spot.view,
                    step: spot.step === index ? undefined : index,
                  },
                  event.currentTarget,
                )
              }
            >
              {view.ordered ? <i>{index + 1}</i> : null}
              <b>{title[lang]}</b>
              <small>{text[lang]}</small>
            </button>
            {spot.view === "install" && index === 1 ? (
              <Levels lang={lang} onMore={() => onPart("worker")} />
            ) : null}
          </Fragment>
        ))}
      </div>
    </>
  );
}

function PartDetail({
  id,
  lang,
  page,
  onPart,
  onBack,
}: {
  id: PartId;
  lang: Locale;
  page: Pages[PartId];
  onPart: (id: PartId) => void;
  onBack: () => void;
}) {
  const { art, name, count, about } = partOf(id);
  const code = codeOf(id, lang);
  const group = GROUPS[groupOf(id)];
  const wires = wiresOf(id);
  return (
    <>
      <div className="pic-row">
        <span>
          {group.name[lang]}{" "}
          {group.namespace ? <code>{group.namespace}</code> : null}
        </span>
        <button type="button" onClick={onBack} aria-label={WORDS.back[lang]}>
          <X aria-hidden="true" />
        </button>
      </div>
      <div className="pic-head">
        <Art id={art} />
        <div>
          <h3 className="pic-name">{name[lang]}</h3>
          {code ? <code>{code}</code> : null}{" "}
          {count ? <em>{count[lang]}</em> : null}
        </div>
      </div>
      {"why" in about ? (
        <GuideText id={id} lang={lang} guide={about} onPart={onPart} />
      ) : (
        <p>
          <Words>{about[lang]}</Words>
        </p>
      )}
      {page ? (
        <Link className="pic-doc" href={page.href}>
          <small>{WORDS.document[lang]}</small>
          <span>{page.title}</span>
          <ArrowRight aria-hidden="true" />
        </Link>
      ) : null}
      {id === "worker" ? <Levels lang={lang} /> : null}
      {wires.length > 0 ? (
        <h4>
          {(id === "docker-worker" ? WORDS.notYet : WORDS.connected)[lang]}{" "}
          {wires.length}
        </h4>
      ) : null}
      {wires.map((index) => {
        const wire = WIRES[index];
        if (!wire) return null;
        const out = wire.from === id;
        const other = out ? wire.to : wire.from;
        const kind = wire.kind ?? "one-way";
        return (
          <button
            key={index}
            type="button"
            className="pic-link"
            onClick={() => onPart(other)}
          >
            <Arrow kind={kind} back={!out} />
            <span className="sr-only">
              {kind === "two-way"
                ? `${WORDS.sends[lang]}, ${WORDS.receives[lang]}`
                : (out ? WORDS.sends : WORDS.receives)[lang]}
            </span>
            <Art id={partOf(other).art} />
            <span>
              <b>{partOf(other).name[lang]}</b>
              <small>{wire.carries[lang]}</small>
            </span>
          </button>
        );
      })}
    </>
  );
}

function GuideText({
  id,
  lang,
  guide,
  onPart,
}: {
  id: PartId;
  lang: Locale;
  guide: Guide;
  onPart: (id: PartId) => void;
}) {
  const compare =
    id === "cron" || id === "reconciler" ? COMPARE[id] : undefined;
  const rows = [
    [WORDS.why, guide.why],
    [id === "docker-worker" ? WORDS.whenSupported : WORDS.when, guide.when],
    [guide.without.label, guide.without.text],
    [WORDS.example, guide.example],
  ] as const;
  return (
    <>
      {compare ? (
        <button
          type="button"
          className="pic-note"
          onClick={() => onPart(compare.other)}
        >
          {compare.timing[lang]} <b>{compare.link[lang]}</b>
        </button>
      ) : null}
      {id === "docker-worker" ? (
        <p className="pic-note">{DOCKER_NOTICE[lang]}</p>
      ) : null}
      <dl className="pic-guide">
        {rows.map(([title, text]) => (
          <div key={title.en}>
            <dt>{title[lang]}</dt>
            <dd>
              <Words>{text[lang]}</Words>
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}
