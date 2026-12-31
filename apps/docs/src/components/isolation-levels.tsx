"use client";

import { useState } from "react";
import type { Locale } from "@/lib/i18n";
import { LEVELS } from "@/lib/picture/words";
import { ArtSprite } from "./picture/art";

type Text = Record<Locale, string>;

const levels: { name: Text; tech: Text; who: Text; text: Text }[] = [
  {
    name: LEVELS.names.light,
    tech: LEVELS.container,
    who: {
      ko: "서버 커널이 바로 처리한다",
      en: "The server kernel handles it directly",
      ja: "サーバーのカーネルが直接処理します",
    },
    text: {
      ko: "worker가 서버의 커널을 다른 프로그램과 함께 쓴다. 가장 빠르고 되는 도구가 많지만, 셋 가운데 격리는 가장 약하다.",
      en: "The worker shares the server's kernel with other programs. It is the fastest and works with the most tools, but its isolation is the weakest of the three.",
      ja: "worker がサーバーのカーネルをほかのプログラムと共有します。最も速く、使えるツールも多いですが、三つの中で隔離は最も弱くなります。",
    },
  },
  {
    name: LEVELS.names.standard,
    tech: same("gVisor"),
    who: {
      ko: "gVisor가 먼저 처리한다",
      en: "gVisor handles it first",
      ja: "gVisor が先に処理します",
    },
    text: {
      ko: "worker와 서버 커널 사이에 gVisor가 들어가 요청을 대신 처리한다. worker가 서버 커널에 직접 닿지 않아 가벼움보다 격리가 강하다. 파일을 자주 읽고 쓰거나 네트워크를 많이 쓰는 일은 조금 느려진다.",
      en: "gVisor stands between the worker and the server kernel and handles requests in its place. The worker does not touch the server kernel directly, so isolation is stronger than Light. Work that reads and writes files often or uses the network a lot gets a little slower.",
      ja: "worker とサーバーのカーネルの間に gVisor が入り、リクエストを代わりに処理します。worker がサーバーのカーネルに直接触れないため、軽量より隔離が強くなります。ファイルを頻繁に読み書きする仕事やネットワークを多く使う仕事は、少し遅くなります。",
    },
  },
  {
    name: LEVELS.names.vm,
    tech: same("Kata"),
    who: {
      ko: "가상머신의 커널이 처리한다",
      en: "The virtual machine's kernel handles it",
      ja: "仮想マシンのカーネルが処理します",
    },
    text: {
      ko: "worker마다 가상머신을 하나 띄우고 그 안에 커널을 따로 둔다. 요청이 서버의 커널이 아니라 그 가상머신의 커널로 간다. 셋 가운데 격리가 가장 강하다.",
      en: "Each worker gets a virtual machine with a kernel of its own. Requests go to that kernel, not to the server's. Its isolation is the strongest of the three.",
      ja: "worker ごとに仮想マシンを一つ起動し、その中に別のカーネルを置きます。リクエストはサーバーのカーネルではなく、その仮想マシンのカーネルへ送られます。三つの中で隔離が最も強くなります。",
    },
  },
];

const words = {
  title: {
    ko: "격리 수준마다 요청을 처리하는 곳이 다르다",
    en: "Each isolation level handles requests in a different place",
    ja: "分離レベルごとにリクエストを処理する場所が違います",
  },
  intro: {
    ko: "worker가 파일을 열거나 통신하면 운영체제의 핵심인 커널에 요청이 간다. 수준을 눌러 차이를 확인한다.",
    en: "When a worker opens a file or uses the network, a request goes to the kernel, the core of the operating system. Select a level to see the difference.",
    ja: "worker がファイルを開いたり通信したりすると、OS の中核であるカーネルにリクエストが送られます。レベルを選んで違いを確認します。",
  },
  group: {
    ko: "실행 격리 수준",
    en: "Execution isolation level",
    ja: "実行の分離レベル",
  },
  foot: {
    ko: "Kubernetes에 설치했을 때의 그림이다. 단일 서버 설치에서는 표준을 골라도 가벼움으로 실행한다.",
    en: "This shows an installation on Kubernetes. A single-server installation runs Standard as Light too.",
    ja: "Kubernetes に設置した場合の図です。単一サーバーの設置では、標準を選んでも軽量で実行します。",
  },
  vm: { ko: "가상머신", en: "VM", ja: "VM" },
  few: { ko: "꼭 필요한 것만", en: "only essentials", ja: "必要なものだけ" },
};

const STANDARD = 1;

/** Who answers what a worker calls, at each isolation level. */
export function IsolationLevels({ lang }: { lang: Locale }) {
  const [picked, setPicked] = useState(STANDARD);
  return (
    <figure className="sheet levels not-prose">
      <ArtSprite />
      <figcaption>
        <b>{words.title[lang]}</b>
        <span>{words.intro[lang]}</span>
      </figcaption>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be this grid's row of drawings */}
      <div role="group" aria-label={words.group[lang]} className="levels-row">
        {levels.map((level, i) => (
          <button
            key={level.name.en}
            type="button"
            aria-pressed={i === picked}
            onClick={() => setPicked(i)}
          >
            <span className="levels-name">
              {level.name[lang]}
              {i === STANDARD ? <em>{LEVELS.default[lang]}</em> : null}
            </span>
            <span className="levels-tech">{level.tech[lang]}</span>
            <Stack level={i} lang={lang} />
            <span className="levels-who">{level.who[lang]}</span>
          </button>
        ))}
      </div>
      <div aria-live="polite" className="levels-text">
        {levels.slice(picked, picked + 1).map((level) => (
          <div key={level.name.en}>
            <Stack level={picked} lang={lang} />
            <p className="levels-name">
              {level.name[lang]} · {level.tech[lang]}
              {picked === STANDARD ? <em>{LEVELS.default[lang]}</em> : null}
            </p>
            <p className="levels-line">{level.who[lang]}</p>
            <p>{level.text[lang]}</p>
          </div>
        ))}
      </div>
      <p className="sheet-foot">{words.foot[lang]}</p>
    </figure>
  );
}

/** A worker over what answers it: the server's kernel, gVisor, or its own. */
function Stack({ level, lang }: { level: number; lang: Locale }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 240 262"
      className="stack"
      textAnchor="middle"
      fontWeight="600"
    >
      {level === 2 ? (
        <>
          <rect className="vm" x="14" y="4" width="212" height="188" rx="16" />
          <text className="vm-name" x="28" y="27" textAnchor="start">
            {words.vm[lang]}
          </text>
        </>
      ) : null}
      <svg
        aria-hidden="true"
        x="72"
        y="14"
        width="88"
        height="88"
        viewBox="0 0 160 160"
      >
        <use href="#pic-execution" />
      </svg>
      <text x="116" y="115">
        worker
      </text>
      <Down to={level === 0 ? 210 : 144} />
      {level === 0 ? null : (
        <Slab x={36} y={148} width={168} own>
          {level === STANDARD ? "gVisor" : LEVELS.ownKernel[lang]}
        </Slab>
      )}
      {level === STANDARD ? (
        <>
          <path className="wire few" d="M116 189V210" />
          <text className="few-name" x="126" y="204" textAnchor="start">
            {words.few[lang]}
          </text>
        </>
      ) : null}
      <Slab x={14} y={215} width={212}>
        {LEVELS.serverKernel[lang]}
      </Slab>
    </svg>
  );
}

function Slab({
  x,
  y,
  width,
  own,
  children,
}: {
  x: number;
  y: number;
  width: number;
  own?: boolean;
  children: string;
}) {
  const face = width - 9;
  return (
    <g transform={`translate(${x} ${y})`} className={own ? "slab own" : "slab"}>
      <path className="side" d={`M0 7 9 0H${width}V28L${face} 35H0Z`} />
      <path className="face" d={`M0 7H${face}V35H0Z`} />
      <text x={face / 2} y="26.5">
        {children}
      </text>
    </g>
  );
}

function Down({ to }: { to: number }) {
  return <path className="wire" d={`M116 122V${to}m-6-7 6 7 6-7`} />;
}

function same(text: string): Text {
  return { ko: text, en: text, ja: text };
}
