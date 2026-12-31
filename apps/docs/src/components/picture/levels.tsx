import type { Locale } from "@/lib/i18n";
import { LEVELS } from "@/lib/picture/words";
import { Cube } from "./art";
import { Words } from "./parts";

const INK = "#223e77";
const TEAL = "#194a59";

const Terminal = () => (
  <>
    <path d="M1 6 30 1 35 5V30L6 35 1 31Z" fill="#249b85" stroke={TEAL} />
    <path d="M1 6 30 1V26L1 31Z" fill={TEAL} stroke={TEAL} />
    <path
      d="M7 13l5 4-5 5m10-2 7-1"
      fill="none"
      stroke="#95eed5"
      strokeWidth={2}
    />
  </>
);

function Layer({
  width,
  own = false,
  children,
}: {
  width: number;
  own?: boolean;
  children: string;
}) {
  const face = width - 5;
  return (
    <>
      <path
        d={`M0 4 5 0H${width}V21L${face} 25H0Z`}
        fill={own ? "#249b85" : "#456bd8"}
      />
      <path d={`M0 4H${face}V25H0Z`} fill={own ? "#c9f6eb" : "#dbe6ff"} />
      <text x={face / 2} y={19} fill={INK} stroke="none">
        {children}
      </text>
    </>
  );
}

/** The three execution isolation levels, drawn side by side. */
export function Levels({
  lang,
  onMore,
}: {
  lang: Locale;
  /** Without it, everything about them is written out. */
  onMore?: () => void;
}) {
  const { names, fits } = LEVELS;
  return (
    <section className="pic-levels">
      <h3>{LEVELS.title[lang]}</h3>
      <svg
        viewBox="0 0 300 158"
        role="img"
        aria-label={LEVELS.picture[lang]}
        fill="currentColor"
        textAnchor="middle"
      >
        <text x={48} y={14}>
          {names.light[lang]}
        </text>
        <text x={142} y={14}>
          {`${names.standard[lang]} · ${LEVELS.default[lang]}`}
        </text>
        <text x={250} y={14}>
          {names.vm[lang]}
        </text>
        <g
          stroke={INK}
          strokeWidth={1.8}
          strokeLinejoin="round"
          strokeLinecap="round"
        >
          <path
            d="M26 85v12m43-12v12M146 59v39"
            stroke="var(--pic-outline-blue, #223e77)"
          />
          <g transform="translate(8 51)">
            <Terminal />
          </g>
          <g transform="translate(52 51) scale(.38)">
            <Cube left="#86a7e8" right="#3152bf" top="#dbe6ff" />
          </g>
          <g transform="translate(128 24)">
            <Terminal />
          </g>
          <g transform="translate(106 65)">
            <Layer width={80} own>
              gVisor
            </Layer>
          </g>
          <g transform="translate(3 97)">
            <Layer width={191}>{LEVELS.serverKernel[lang]}</Layer>
          </g>
          <rect
            x={204}
            y={25}
            width={92}
            height={97}
            rx={11}
            stroke={TEAL}
            fill="#c9f6eb"
          />
          <path d="M250 68v12" stroke={TEAL} />
          <g transform="translate(232 34)">
            <Terminal />
          </g>
          <g transform="translate(207 80)">
            <Layer width={86} own>
              {LEVELS.ownKernel[lang]}
            </Layer>
          </g>
        </g>
        <text x={48} y={146}>
          {LEVELS.container[lang]}
        </text>
        <text x={146} y={146}>
          gVisor
        </text>
        <text x={250} y={146}>
          Kata
        </text>
      </svg>
      <ul>
        {(["light", "standard", "vm"] as const).map((level) => (
          <li key={level}>
            <b>{names[level][lang]}</b> · {fits[level][lang]}
          </li>
        ))}
      </ul>
      {onMore ? (
        <button type="button" className="pic-more" onClick={onMore}>
          {LEVELS.more[lang]}
        </button>
      ) : (
        <dl className="pic-guide">
          {LEVELS.details.map(({ title, text }) => (
            <div key={title.en}>
              <dt>{title[lang]}</dt>
              <dd>
                <Words>{text[lang]}</Words>
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
