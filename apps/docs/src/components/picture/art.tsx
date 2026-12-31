/*
 * Every drawing of the pictures, once, as SVG symbols that `Art` refers to.
 * In the dark theme the outlines and the shade on the ground take other colours
 * (picture.css); without those properties they are the ones written here.
 */
import type { ReactNode } from "react";

const symbolId = (art: string) => `pic-${art}`;

export function Art({ id }: { id: string }) {
  return (
    <svg className="pic-art" aria-hidden="true">
      <use href={`#${symbolId(id)}`} />
    </svg>
  );
}

const Rack = () => (
  <>
    <path d="M17 22 60 12 82 23V74L39 85 17 74Z" fill="#86a7e8" />
    <path d="M17 22 60 12 82 23 39 34Z" fill="#dbe6ff" />
    <path d="M39 34 82 23V74L39 85Z" fill="#3152bf" />
    <path d="M42 36 79 27V71L42 81Z" fill="#456bd8" />
    <path d="M24 23 59 15 73 22" stroke="#f7faff" />
    <path d="M21 29v39l12 6" stroke="#c3d8ff" />
    <path d="M44 39 76 31V42L44 50ZM44 56 76 48V59L44 67Z" fill="#fff" />
    <path
      d="M22 34l11 6M22 42l11 6M22 50l11 6M49 43l12-3M49 60l12-3"
      stroke="#7999df"
      strokeWidth={2.4}
    />
    <ellipse cx={71} cy={38} rx={2} ry={2} fill="#194a59" stroke="none" />
    <ellipse cx={71} cy={55} rx={2} ry={2} fill="#194a59" stroke="none" />
    <path d="M47 75l23-6" stroke="#acc6ff" strokeWidth={2} />
  </>
);

const Bubble = () => (
  <>
    <path
      d="M14 25 76 14Q87 12 87 23V64Q87 72 78 74L44 80 27 92 23 87 24 83Q10 86 7 77V36Q7 27 14 25Z"
      fill="#3152bf"
    />
    <path
      d="M12 21 69 11Q79 9 79 19V60Q79 68 70 69L39 75 23 87 25 77 15 79Q6 80 6 70V30Q6 22 12 21Z"
      fill="url(#pic-bubble-blue)"
    />
    <path d="M15 26 67 17" stroke="#a9c4ff" strokeWidth={2} />
  </>
);

const Monitor = () => (
  <>
    <path d="M15 22 82 10 89 17V70L17 83Z" fill="#365893" />
    <path d="M12 20 82 9V66L12 79Z" fill="url(#pic-terminal-screen)" />
    <path d="M17 25 76 15" stroke="#577d99" strokeWidth={1.6} />
    <path
      d="M18 53l13-2 7-16 11 26 10-36 8 19 9-2"
      stroke="#95eed5"
      strokeWidth={3}
    />
    <path d="M42 75v9m17-12v9M27 88l47-8" strokeWidth={3} />
    <path d="M26 84 73 76" stroke="#afc9f8" strokeWidth={1.5} />
  </>
);

export function Cube({
  left,
  right,
  top,
}: {
  left: string;
  right: string;
  top: string;
}) {
  return (
    <>
      <path d="M12 29 53 10 88 28V72L47 92 12 74Z" fill={left} />
      <path d="M47 47 88 28V72L47 92Z" fill={right} />
      <path d="M12 29 53 10 88 28 47 47Z" fill={top} />
      <path d="M19 31 53 15 78 27" stroke="#fff" strokeWidth={1.7} />
      <path d="M17 37v31l8 4" stroke="#ffffffad" strokeWidth={2} />
      <path d="M53 82l27-13" stroke="#ffffff70" strokeWidth={1.7} />
    </>
  );
}

const OUTLINE = {
  blue: {
    line: "var(--pic-outline-blue, #223e77)",
    ground: "var(--pic-ground, #e2eaf9)",
  },
  teal: {
    line: "var(--pic-outline-teal, #194a59)",
    ground: "var(--pic-ground, #d9eee9)",
  },
  purple: {
    line: "var(--pic-outline-purple, #503877)",
    ground: "var(--pic-ground, #eae5fa)",
  },
};

function Drawing({
  art,
  tone = "blue",
  children,
}: {
  art: string;
  tone?: keyof typeof OUTLINE;
  children: ReactNode;
}) {
  return (
    <symbol id={symbolId(art)} viewBox="0 0 100 100">
      <g
        fill="none"
        stroke={OUTLINE[tone].line}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <ellipse
          cx={50}
          cy={87}
          rx={37}
          ry={6}
          fill={OUTLINE[tone].ground}
          stroke="none"
        />
        {children}
      </g>
    </symbol>
  );
}

function Shade({
  name,
  from,
  to,
  x1 = 0,
  x2 = 1,
}: {
  name: string;
  from: string;
  to: string;
  x1?: number;
  x2?: number;
}) {
  return (
    <linearGradient id={`pic-${name}`} x1={x1} y1={0} x2={x2} y2={1}>
      <stop stopColor={from} />
      <stop offset={1} stopColor={to} />
    </linearGradient>
  );
}

export function ArtSprite() {
  return (
    <svg
      width={0}
      height={0}
      aria-hidden="true"
      className="absolute overflow-hidden"
    >
      <defs>
        <Shade name="ice" from="#fff" to="#c6d9ff" x2={0.75} />
        <Shade name="lilac" from="#d3c2ff" to="#8663dc" x2={0.75} />
        <Shade name="sea" from="#a9edff" to="#4c87da" x2={0.75} />
        <Shade name="chip-top" from="#769bff" to="#345ae5" x2={0.9} />
        <Shade
          name="bubble-blue"
          from="#7399ff"
          to="#3a61e7"
          x1={0.1}
          x2={0.8}
        />
        <Shade name="terminal-edge" from="#b2f2df" to="#49c5a7" />
        <Shade name="terminal-screen" from="#28465a" to="#142a42" />
        <symbol id={symbolId("incoming")} viewBox="0 0 160 160">
          <ellipse
            cx={79}
            cy={135}
            rx={57}
            ry={11}
            fill="var(--pic-ground, #e6ecf8)"
          />
          <g
            stroke="var(--pic-outline-blue, #223b70)"
            strokeWidth={2.6}
            strokeLinejoin="round"
            strokeLinecap="round"
          >
            <path
              d="M50 36 123 23Q132 21 136 28L142 35V82Q142 91 133 93L125 95 126 113 103 99 57 107Q48 108 44 102L38 94V49Q38 39 50 36Z"
              fill="#3152bf"
            />
            <path
              d="M47 32 122 19Q134 17 134 29V78Q134 87 125 89L117 90 118 106 97 94 48 102Q37 104 37 92V45Q37 34 47 32Z"
              fill="url(#pic-bubble-blue)"
            />
            <path
              d="m47 39 72-13"
              fill="none"
              stroke="#98b6ff"
              strokeWidth={2}
            />
            <g fill="#fff" stroke="none">
              <circle cx={68} cy={57} r={4.3} />
              <circle cx={86} cy={54} r={4.3} />
              <circle cx={104} cy={51} r={4.3} />
            </g>
            <path
              d="m29 73 62-11q8-1 13 5l5 7v35q0 9-9 11l-41 7-20 14-5-6 2-5-5 1q-7 1-11-5l-5-6V86q0-10 14-13Z"
              fill="#bdcffa"
            />
            <path
              d="m24 68 63-11q12-2 12 10v36q0 9-10 11l-36 6-19 15 2-12-11 2q-11 2-11-10V81q0-11 10-13Z"
              fill="#fff"
            />
            <path
              d="m28 84 53-9M28 96l36-6"
              fill="none"
              stroke="#486ed9"
              strokeWidth={4.5}
            />
            <path
              d="M19 53 10 48M29 43l-4-10"
              stroke="#7294ec"
              strokeWidth={3}
            />
          </g>
        </symbol>
        <symbol id={symbolId("decision")} viewBox="0 0 160 160">
          <ellipse
            cx={80}
            cy={135}
            rx={62}
            ry={12}
            fill="var(--pic-ground, #dfe8fc)"
          />
          <g
            stroke="var(--pic-outline-blue, #203d7b)"
            strokeWidth={2.5}
            strokeLinejoin="round"
            strokeLinecap="round"
          >
            <path
              d="m18 90 60-27q3-1 6 0l58 27v13q0 3-4 5l-54 27q-4 2-8 0l-54-27q-4-2-4-5Z"
              fill="#9eb9f3"
            />
            <path d="m80 120 62-30v13q0 3-4 5l-54 27-4 1Z" fill="#789ce5" />
            <path
              d="M22 85 76 59q4-2 8 0l54 26q8 4 0 8l-54 26q-4 2-8 0L22 93q-8-4 0-8Z"
              fill="#eaf1ff"
            />
            <path d="M80 121v12" fill="none" />
            <path
              d="m30 102 14 7M114 110l13-6"
              fill="none"
              stroke="#edf5ff"
              strokeWidth={2.5}
            />
            <path
              d="m18 67 60-27q3-1 6 0l58 27v13q0 3-4 5L84 112q-4 2-8 0L22 85q-4-2-4-5Z"
              fill="#c7d8ff"
            />
            <path d="M80 97l62-30v13q0 3-4 5L84 112l-4 1Z" fill="#94b1f1" />
            <path
              d="M22 62 76 36q4-2 8 0l54 26q8 4 0 8L84 96q-4 2-8 0L22 70q-8-4 0-8Z"
              fill="#f3f7ff"
            />
            <path d="M80 98v12" fill="none" />
            <path
              d="m30 78 14 7M114 86l13-6"
              fill="none"
              stroke="#fff"
              strokeWidth={2.5}
            />
            <path
              d="M18 46 78 18q3-1 6 0l58 28v12q0 3-4 5L84 90q-4 2-8 0L22 63q-4-2-4-5Z"
              fill="#4167df"
            />
            <path d="m80 76 62-30v12q0 3-4 5L84 90l-4 1Z" fill="#2547b0" />
            <path
              d="M22 40 76 14q4-2 8 0l54 26q8 4 0 8L84 74q-4 2-8 0L22 48q-8-4 0-8Z"
              fill="url(#pic-chip-top)"
            />
            <path d="M80 77v12" fill="none" />
            <path
              d="M30 42 79 19l49 23"
              fill="none"
              stroke="#a9c4ff"
              strokeWidth={1.8}
            />
            <g stroke="#fff" fill="none" strokeWidth={4}>
              <path d="m56 49 14-7q5-3 10 0l11 5q4 2 9-1l6-3" />
              <path d="m76 41 12-6" />
            </g>
            <g fill="#fff" stroke="none">
              <ellipse cx={53} cy={51} rx={6.5} ry={4.5} />
              <ellipse cx={90} cy={33} rx={6.5} ry={4.5} />
              <ellipse cx={108} cy={42} rx={6.5} ry={4.5} />
            </g>
          </g>
        </symbol>
        <symbol id={symbolId("response")} viewBox="0 0 160 160">
          <ellipse
            cx={77}
            cy={133}
            rx={52}
            ry={10}
            fill="var(--pic-ground, #dfe9ff)"
          />
          <g
            stroke="var(--pic-outline-blue, #233e7d)"
            strokeWidth={2.8}
            strokeLinejoin="round"
            strokeLinecap="round"
          >
            <path
              d="m36 46 74-14q10-2 15 5l7 9v51q0 12-12 14l-45 8-24 19-7-8 2-6-6 1q-9 1-14-7l-6-8V61q0-12 16-15Z"
              fill="#2d50bf"
            />
            <path
              d="m31 38 75-14q16-3 16 13v51q0 13-13 15l-41 8-24 19 2-15-13 2q-14 2-14-13V54q0-13 12-16Z"
              fill="url(#pic-bubble-blue)"
            />
            <path
              d="m31 46 72-14"
              fill="none"
              stroke="#9ab8ff"
              strokeWidth={2.3}
            />
            <path
              d="m47 74 15 13 31-36"
              fill="none"
              stroke="#fff"
              strokeWidth={8}
            />
            <path
              d="M129 14v19M119.5 23.5h19"
              fill="none"
              stroke="#4f79e3"
              strokeWidth={3}
            />
            <path
              d="M143 39v11M137.5 44.5h11"
              fill="none"
              stroke="#7c9bef"
              strokeWidth={2.5}
            />
          </g>
        </symbol>
        <symbol id={symbolId("execution")} viewBox="0 0 160 160">
          <ellipse
            cx={80}
            cy={136}
            rx={62}
            ry={11}
            fill="var(--pic-ground, #d8efe9)"
          />
          <g
            stroke="var(--pic-outline-teal, #1b495a)"
            strokeWidth={2.6}
            strokeLinejoin="round"
            strokeLinecap="round"
          >
            <path
              d="m31 36 86-15q9-2 14 5l6 8v75q0 9-10 11l-84 15q-9 2-15-5l-7-9V49q0-11 10-13Z"
              fill="#36ae96"
            />
            <path
              d="m27 30 86-15q15-3 15 11v75q0 10-11 12l-85 15q-14 2-14-11V43q0-11 9-13Z"
              fill="url(#pic-terminal-edge)"
            />
            <path d="M18 53 128 34" fill="none" />
            <g fill="#285e66" stroke="none">
              <circle cx={30} cy={41} r={2.7} />
              <circle cx={40} cy={39.3} r={2.7} />
              <circle cx={50} cy={37.5} r={2.7} />
            </g>
            <path
              d="m26 60 94-16v55q0 5-5 6l-84 15q-5 1-5-5Z"
              fill="url(#pic-terminal-screen)"
              strokeWidth={1.8}
            />
            <path
              d="m40 74 14 9-14 14M63 94l21-4"
              fill="none"
              stroke="#a1f7d9"
              strokeWidth={5.5}
            />
            <path d="m96 100 24-12 24 12v27l-24 13-24-13Z" fill="#7cddc2" />
            <path d="m120 112 24-12v27l-24 13Z" fill="#36b79c" />
            <path d="m96 100 24-12 24 12-24 12Z" fill="#d0f8e9" />
            <path d="M120 112v28m-12-46 24 12v10" fill="none" />
            <path
              d="M100 106v15l6 3"
              fill="none"
              stroke="#c9f9ea"
              strokeWidth={2.2}
            />
          </g>
        </symbol>
        <Drawing art="api">
          <Rack />
          <path d="M10 55 39 49 44 55V79L15 85 10 80Z" fill="#a1bbf0" />
          <path d="M10 55 39 49V74L10 80Z" fill="#fff" />
          <path d="M16 66h14m-5-5 5 5-5 5" stroke="#4566db" strokeWidth={2.8} />
          <path d="M13 58 35 54" stroke="#dce8ff" strokeWidth={1.5} />
        </Drawing>
        <Drawing art="slack">
          <g transform="translate(8 0) scale(0.95)">
            <Rack />
          </g>
          <g transform="translate(2 27) scale(0.7)">
            <Bubble />
            <path d="M19 36 60 29M19 49 47 44" stroke="#fff" strokeWidth={4} />
          </g>
        </Drawing>
        <Drawing art="scheduler">
          <path d="M12 20 75 9 82 17V76L19 87 12 80Z" fill="#7e9ddb" />
          <path d="M12 20 75 9V70L12 81Z" fill="url(#pic-ice)" />
          <path d="M12 20 75 9V24L12 35Z" fill="url(#pic-bubble-blue)" />
          <path d="M17 24 68 15" stroke="#aac4ff" strokeWidth={1.7} />
          <path d="M24 12v13M64 5v12" strokeWidth={4} />
          <path
            d="M22 46l12-2M22 57l12-2M22 68l12-2"
            stroke="#678beb"
            strokeWidth={2.8}
          />
          <ellipse cx={64} cy={65} rx={24} ry={24} fill="#31a58d" />
          <ellipse cx={61} cy={62} rx={24} ry={24} fill="#f7fffd" />
          <path d="M44 54Q49 41 65 42" stroke="#c6f3e8" strokeWidth={2} />
          <path d="M61 46V62L73 69" stroke="#078675" strokeWidth={3} />
          <ellipse
            cx={61}
            cy={62}
            rx={2.3}
            ry={2.3}
            fill="#078675"
            stroke="none"
          />
        </Drawing>
        <Drawing art="proxy" tone="teal">
          <path
            d="M13 27 49 9 86 24V51Q86 76 53 92 13 78 13 51Z"
            fill="#259d87"
          />
          <path
            d="M11 25 47 8 78 20V49Q78 71 47 86 11 71 11 50Z"
            fill="url(#pic-terminal-edge)"
          />
          <path
            d="M18 31 47 16 71 25V48Q71 66 47 78 18 66 18 49Z"
            fill="#f5fffc"
          />
          <path d="M16 27 47 12 71 22" stroke="#d7fff2" strokeWidth={1.7} />
          <path d="M23 35v13Q23 61 39 69" stroke="#b8e9dc" />
          <path d="M30 47l11 10 20-25" stroke="#0aa48b" strokeWidth={5} />
          <path d="M61 66H82L87 60 94 67 88 73H61Z" fill="#ffc65c" />
          <ellipse cx={59} cy={68} rx={10} ry={10} fill="#ffc65c" />
          <path d="M53 65Q56 60 61 62" stroke="#fff1c1" />
          <ellipse cx={59} cy={68} rx={3} ry={3} fill="#fff" stroke="none" />
        </Drawing>
        <Drawing art="db" tone="purple">
          <g transform="translate(0 36)">
            <path d="M16 22V40C16 59 84 59 84 40V22Z" fill="url(#pic-lilac)" />
            <path
              d="M72 29V42Q71 48 57 51Q84 51 84 40V22Z"
              fill="#8663d2"
              stroke="none"
            />
            <ellipse cx={50} cy={22} rx={34} ry={13} fill="#eee9ff" />
            <ellipse
              cx={50}
              cy={22}
              rx={23}
              ry={8}
              fill="#c8b7ff"
              stroke="none"
            />
            <path d="M30 19Q43 13 61 17" stroke="#fff" />
            <path d="M61 44l12-3" stroke="#fff" strokeWidth={2.8} />
            <path d="M21 34v5q0 4 7 6" stroke="#e5dbff" strokeWidth={1.5} />
          </g>
          <g transform="translate(0 18)">
            <path d="M16 22V40C16 59 84 59 84 40V22Z" fill="url(#pic-lilac)" />
            <path
              d="M72 29V42Q71 48 57 51Q84 51 84 40V22Z"
              fill="#8663d2"
              stroke="none"
            />
            <ellipse cx={50} cy={22} rx={34} ry={13} fill="#eee9ff" />
            <ellipse
              cx={50}
              cy={22}
              rx={23}
              ry={8}
              fill="#c8b7ff"
              stroke="none"
            />
            <path d="M30 19Q43 13 61 17" stroke="#fff" />
            <path d="M61 44l12-3" stroke="#fff" strokeWidth={2.8} />
            <path d="M21 34v5q0 4 7 6" stroke="#e5dbff" strokeWidth={1.5} />
          </g>
          <g transform="translate(0 0)">
            <path d="M16 22V40C16 59 84 59 84 40V22Z" fill="url(#pic-lilac)" />
            <path
              d="M72 29V42Q71 48 57 51Q84 51 84 40V22Z"
              fill="#8663d2"
              stroke="none"
            />
            <ellipse cx={50} cy={22} rx={34} ry={13} fill="#eee9ff" />
            <ellipse
              cx={50}
              cy={22}
              rx={23}
              ry={8}
              fill="#c8b7ff"
              stroke="none"
            />
            <path d="M30 19Q43 13 61 17" stroke="#fff" />
            <path d="M61 44l12-3" stroke="#fff" strokeWidth={2.8} />
            <path d="M21 34v5q0 4 7 6" stroke="#e5dbff" strokeWidth={1.5} />
          </g>
        </Drawing>
        <Drawing art="files" tone="purple">
          <path d="M12 23 70 13 80 24 91 22V75L12 86Z" fill="#8663dc" />
          <path d="M12 23 70 13 80 24 84 25V73L12 86Z" fill="url(#pic-lilac)" />
          <path d="M25 17 64 9 78 21V68L25 75Z" fill="#e2d9ff" />
          <path d="M30 20 61 14" stroke="#fff" strokeWidth={1.7} />
          <path
            d="M33 32 60 27M33 41 70 34"
            stroke="#8b70d5"
            strokeWidth={2.8}
          />
          <path d="M7 48 88 34 80 78 15 90Z" fill="#d5c6ff" />
          <path d="M12 53 80 41" stroke="#fff" strokeWidth={2} />
          <path d="M17 58 21 82" stroke="#f3efff" />
          <path d="M34 65 61 60" stroke="#8660d1" strokeWidth={3} />
        </Drawing>
        <Drawing art="disk" tone="teal">
          <g transform="translate(2 5) scale(0.94)">
            <Cube
              left="url(#pic-terminal-edge)"
              right="#249b85"
              top="#c9f6eb"
            />
            <ellipse cx={50} cy={28} rx={22} ry={10} fill="#fff" />
            <ellipse
              cx={50}
              cy={28}
              rx={8}
              ry={4}
              fill="url(#pic-terminal-edge)"
            />
            <ellipse cx={26} cy={60} rx={4} ry={4} fill="#fff" stroke="none" />
            <path d="M57 62l23-11M57 72l15-7" stroke="#fff" strokeWidth={2.8} />
          </g>
        </Drawing>
        <Drawing art="docker-worker" tone="teal">
          <Cube left="#a8d7e6" right="#38697c" top="#e3f6fa" />
          <path
            d="M20 41v28m10-23v28m9-22v25M29 28l24-11M43 35l26-13"
            stroke="#609bb0"
            strokeWidth={2.8}
          />
          <path
            d="M56 54l6 5-6 8m10-5 11-5"
            stroke="#c4f3e8"
            strokeWidth={2.8}
          />
        </Drawing>
        <Drawing art="packages" tone="purple">
          <Cube left="#ffda91" right="#dc9140" top="#ffefc2" />
          <path d="M25 23 36 18 71 36V52L61 57V41Z" fill="#b59be3" />
          <path d="M30 23 61 39" stroke="#e4d6fa" strokeWidth={1.7} />
          <path d="M19 48 39 58V71L19 61Z" fill="#fff" />
        </Drawing>
        <Drawing art="web">
          <path d="M12 20 80 9 87 16V74L20 87 12 80Z" fill="#668bd6" />
          <path d="M12 20 80 9V68L12 81Z" fill="url(#pic-ice)" />
          <path d="M13 34 80 23" stroke="#223e77" strokeWidth={2} />
          <path d="M16 38 75 28" stroke="#fff" strokeWidth={1.7} />
          <ellipse cx={20} cy={26} rx={2} ry={2} fill="#223e77" stroke="none" />
          <ellipse
            cx={28}
            cy={24.6}
            rx={2}
            ry={2}
            fill="#223e77"
            stroke="none"
          />
          <ellipse
            cx={36}
            cy={23.2}
            rx={2}
            ry={2}
            fill="#223e77"
            stroke="none"
          />
          <path
            d="M21 46 54 40M21 55 42 51M21 64 49 59"
            stroke="#6591ec"
            strokeWidth={2.8}
          />
          <path
            d="M55 48 88 63 77 67 85 84 75 89 67 72 54 81Z"
            fill="url(#pic-bubble-blue)"
          />
          <path d="M59 54 79 63" stroke="#b9d1ff" strokeWidth={1.7} />
        </Drawing>
        <Drawing art="models">
          <path
            d="M26 80C1 80 0 45 21 42 27 12 67 13 74 37 99 38 104 77 76 79Z"
            fill="#779bde"
          />
          <path
            d="M26 75C1 75 0 40 21 37 27 7 67 8 74 32 99 33 104 72 76 74Z"
            fill="url(#pic-ice)"
          />
          <path
            d="M14 51Q16 42 25 42Q36 13 60 25"
            stroke="#fff"
            strokeWidth={2.3}
          />
          <path
            d="M29 54 48 32 70 51 50 64 29 54 70 51M48 32 50 64"
            stroke="#223e77"
            strokeWidth={2}
          />
          <ellipse cx={29} cy={54} rx={5} ry={5} fill="#fff" stroke="#223e77" />
          <ellipse cx={48} cy={32} rx={5} ry={5} fill="#fff" stroke="#223e77" />
          <ellipse cx={70} cy={51} rx={5} ry={5} fill="#fff" stroke="#223e77" />
          <ellipse cx={50} cy={64} rx={5} ry={5} fill="#fff" stroke="#223e77" />
        </Drawing>
        <Drawing art="github">
          <path d="M18 20 72 10 83 17V75L29 87 18 79Z" fill="#a9c0f5" />
          <path d="M18 20 72 10 83 17 29 27Z" fill="#e6eeff" />
          <path d="M29 27 83 17V75L29 87Z" fill="url(#pic-bubble-blue)" />
          <path d="M33 31 78 23" stroke="#aac4ff" strokeWidth={2} />
          <path d="M22 28v45" stroke="#f4f7ff" strokeWidth={1.7} />
          <path
            d="M43 40V69M43 59C43 44 67 56 67 36"
            stroke="#fff"
            strokeWidth={2.8}
          />
          <ellipse cx={43} cy={40} rx={4} ry={4} fill="#fff" stroke="none" />
          <ellipse cx={43} cy={69} rx={4} ry={4} fill="#fff" stroke="none" />
          <ellipse cx={67} cy={36} rx={4} ry={4} fill="#fff" stroke="none" />
        </Drawing>
        <Drawing art="mcp" tone="teal">
          <path d="M56 18 79 12 89 21V68L62 75 56 70Z" fill="#2fa58e" />
          <path d="M56 18 79 12V62L56 70Z" fill="#e2fcf7" />
          <path d="M60 22 74 18" stroke="#fff" strokeWidth={2} />
          <path d="M62 29l10-2m-10 10 10-2" stroke="#194a59" strokeWidth={2} />
          <ellipse cx={68} cy={49} rx={4} ry={4} fill="#194a59" stroke="none" />
          <path
            d="M27 60V73Q27 88 49 85 69 84 69 73M16 39V23M36 37V20"
            strokeWidth={5}
          />
          <path
            d="M7 39 45 32V49Q45 65 23 65 7 65 7 52Z"
            fill="url(#pic-terminal-edge)"
          />
          <path d="M12 43 40 38M12 49v4q0 6 7 6" stroke="#d7fff3" />
        </Drawing>
        <Drawing art="sites">
          <ellipse cx={47} cy={46} rx={37} ry={37} fill="url(#pic-sea)" />
          <ellipse cx={47} cy={46} rx={16} ry={37} stroke="#fff" />
          <path
            d="M11 46H83M47 10V82M18 26Q47 39 76 26M18 66Q47 53 76 66"
            stroke="#fff"
            strokeWidth={1.5}
          />
          <path d="M16 39Q19 20 39 15" stroke="#d2f5ff" strokeWidth={2} />
          <path d="M63 59 90 71 79 75 86 88 77 92 70 78 61 84Z" fill="#fff" />
        </Drawing>
        <Drawing art="monitoring">
          <Monitor />
        </Drawing>
        <Drawing art="metrics">
          <Monitor />
          <ellipse
            cx={77}
            cy={77}
            rx={13}
            ry={13}
            fill="#e5f8f3"
            stroke="none"
          />
          <path d="M70 77h14m-7-7v14" stroke="#078675" strokeWidth={3} />
        </Drawing>
        <Drawing art="login">
          <path d="M11 22 71 10 82 19V79L21 90 11 83Z" fill="#658ad1" />
          <path d="M11 22 71 10V72L11 83Z" fill="url(#pic-ice)" />
          <path d="M17 26 65 17" stroke="#fff" strokeWidth={2} />
          <ellipse
            cx={41}
            cy={38}
            rx={11}
            ry={11}
            fill="url(#pic-bubble-blue)"
          />
          <path d="M21 67Q26 43 58 51L61 60Z" fill="url(#pic-bubble-blue)" />
          <path d="M63 52h29m-8-9 9 9-9 9" stroke="#089e84" strokeWidth={4} />
        </Drawing>
        <Drawing art="kms" tone="purple">
          <path d="M23 48C16 1 73 0 73 41" strokeWidth={12} />
          <path d="M23 48C16 1 73 0 73 41" stroke="#d5cbff" strokeWidth={7} />
          <path d="M23 34Q30 11 51 15" stroke="#fff" strokeWidth={1.7} />
          <path d="M12 41 80 30 88 40V78L19 90 12 81Z" fill="#8462ca" />
          <path d="M12 41 80 30V70L12 81Z" fill="url(#pic-lilac)" />
          <path d="M17 46 74 36" stroke="#eee5ff" strokeWidth={2} />
          <path d="M44 64a9 9 0 1 1 10-2l4 11-18 3Z" fill="#ffe7a4" />
        </Drawing>
        <Drawing art="reconciler">
          <path d="M34 58 78 9Q89 4 91 15L54 73Z" fill="#3152bf" />
          <path
            d="M34 54 75 9Q84 4 87 13L51 68Z"
            fill="url(#pic-bubble-blue)"
          />
          <path d="M43 52 75 15" stroke="#b4ceff" strokeWidth={2} />
          <path d="M34 54 57 72 24 91 7 74Z" fill="url(#pic-ice)" />
          <path d="M17 76l13-8m-6 15 12-9" stroke="#6794e8" strokeWidth={2.8} />
          <path d="M17 71 33 61" stroke="#fff" />
        </Drawing>
        <Drawing art="cron">
          <path d="M24 34H76L70 79H30Z" fill="#88a7e4" />
          <path d="M24 34H69L64 76H30Z" fill="url(#pic-ice)" />
          <path d="M17 32H83M40 24H60" strokeWidth={3} />
          <path d="M40 43V68M58 43V68" stroke="#223e77" strokeWidth={3} />
          <path d="M30 38H64M34 43V65" stroke="#fff" />
          <path
            d="M9 65Q49 112 90 64M10 82V64L28 66"
            stroke="#04a58e"
            strokeWidth={5}
          />
        </Drawing>
        <Drawing art="prepull">
          <g transform="translate(4 20) scale(0.76)">
            <Cube left="#d6e3fa" right="#7899d9" top="#edf4ff" />
          </g>
          <path
            d="M42 6V47M26 31 42 48 58 31"
            stroke="var(--pic-arrow, #223e77)"
            strokeWidth={6}
          />
        </Drawing>
      </defs>
    </svg>
  );
}
