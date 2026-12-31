"use client";

import {
  ChevronRight,
  Clock,
  Database,
  Layers,
  Plus,
  ShieldCheck,
} from "lucide-react";
import type { Locale } from "@/lib/i18n";
import { type ViewId, viewOf } from "@/lib/picture/views";
import { CHAPTERS, FLOW, WORDS } from "@/lib/picture/words";
import { Art } from "./art";
import type { Pages } from "./panel";
import { Installed, PictureWindow, useSpot } from "./window";

const NODES = [
  ["incoming", "incoming"],
  ["decision", "decision"],
  ["reply", "response"],
  ["work", "execution"],
] as const;

const CARDS = [
  ["install", Layers],
  ["network", ShieldCheck],
  ["storage", Database],
] as const;

/** From a message or a schedule to an answer or a piece of work. */
export function FlowPicture({ lang, pages }: { lang: Locale; pages: Pages }) {
  const opened = useSpot();
  const opens = (view: ViewId) => ({
    type: "button" as const,
    "data-view": view,
    "aria-haspopup": "dialog" as const,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      event.currentTarget.focus({ preventScroll: true });
      opened.go({ view });
    },
  });
  const nameOf = (view: ViewId) => viewOf(view).name[lang];
  return (
    <div className="pic pic-flow not-prose">
      <section className="pic-figure" aria-label={WORDS.flowTitle[lang]}>
        <div className="pic-stage">
          <WideWires />
          {NODES.map(([view, art]) => (
            <button
              key={view}
              className="pic-node"
              data-at={view}
              {...opens(view)}
            >
              <Art id={art} />
              <span className="pic-copy">
                <b>
                  {nameOf(view)}
                  <span className="pic-plus">
                    <Plus aria-hidden="true" />
                  </span>
                </b>
                <span>
                  {FLOW[view][lang].split("\n").map((line, index) => (
                    // One line each when wide; run together when narrow, where
                    // Japanese may break between them but takes no space.
                    <span key={line}>
                      {index > 0 ? (lang === "ja" ? "\u200b" : " ") : ""}
                      {line}
                    </span>
                  ))}
                </span>
              </span>
            </button>
          ))}
          <TallWires />
          <button className="pic-routine" {...opens("routine")}>
            <Clock aria-hidden="true" />
            <span>
              <b>{nameOf("routine")}</b>
              <span className="pic-wide">{FLOW.routine[lang]}</span>
              <span className="pic-tall">{WORDS.routineShort[lang]}</span>
            </span>
            <ChevronRight aria-hidden="true" />
          </button>
        </div>
      </section>
      <div className="pic-chapters">
        {CARDS.map(([view, Icon]) => (
          <button key={view} data-tone={viewOf(view).tone} {...opens(view)}>
            <span className="pic-tile">
              <Icon aria-hidden="true" />
            </span>
            <span>
              <b>{nameOf(view)}</b>
              <span>{CHAPTERS[view][lang]}</span>
            </span>
            <ChevronRight aria-hidden="true" />
          </button>
        ))}
      </div>
      <Installed lang={lang} />
      <PictureWindow lang={lang} pages={pages} {...opened} />
    </div>
  );
}

const WideWires = () => (
  <svg
    className="pic-flow-wires pic-wide"
    viewBox="0 0 1000 355"
    preserveAspectRatio="none"
    aria-hidden="true"
  >
    <g data-kind="common">
      <path d="M201 132.5H319" />
      <path d="m311 126.5 8 6-8 6" />
      <path d="M460 132.5H499" />
    </g>
    <g data-kind="answer">
      <path d="M499 132.5C535 132.5 520 85 558 85H604" />
      <path d="m596 79 8 6-8 6" />
    </g>
    <g data-kind="job">
      <path d="M499 132.5C539 132.5 520 262.5 565 262.5H604" />
      <path d="m596 256.5 8 6-8 6" />
      <path
        d="M456 317.5H540Q565 317.5 565 292.5V262.5"
        strokeWidth={2}
        strokeDasharray="4.3 5.4"
      />
      <circle cx={565} cy={262.5} r={3.2} className="pic-join" />
    </g>
    <circle cx={499} cy={132.5} r={4.2} className="pic-fork" />
  </svg>
);

const TallWires = () => (
  <>
    <svg
      className="pic-flow-wires pic-tall"
      data-at="first"
      viewBox="0 0 1000 80"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <g data-kind="common">
        <path d="M180 0V78" />
        <path d="m167 61 13 17 13-17" />
      </g>
    </svg>
    <svg
      className="pic-flow-wires pic-tall"
      data-at="branch"
      viewBox="0 0 1000 130"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <g data-kind="common">
        <path d="M180 0V27Q180 57 210 57H250" />
      </g>
      <g data-kind="answer">
        <path d="M250 57V124" />
        <path d="m237 107 13 17 13-17" />
      </g>
      <g data-kind="job">
        <path d="M250 57H720Q750 57 750 87V124" />
        <path d="m737 107 13 17 13-17" />
      </g>
      <circle cx={250} cy={57} r={8} className="pic-fork" />
    </svg>
    <svg
      className="pic-flow-wires pic-tall"
      data-at="routine"
      viewBox="0 0 1000 105"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <g data-kind="job">
        <path d="M545 105H718Q750 105 750 73V18" strokeDasharray="9 12" />
        <path d="M750 18V2M737 19 750 2 763 19" />
      </g>
    </svg>
  </>
);
