import {
  createElement,
  Fragment,
  type ReactElement,
  type ReactNode,
  type SVGProps,
} from "react";

/*
 * The harbour characters, drawn in layers on a box of 120 units: `all` is the
 * posture of a state (back limbs, body, front limbs, face), `fx` is smoke,
 * spray and sparks. A drawing names only the part it paints; the character's
 * colour sets those parts. What a kind is known by (a lamp, glass, a beak) has
 * a colour of its own and never changes. `simple` is the one for 20 to 32px:
 * the same outline and face, no shading or effects, larger eyes.
 */

export type CharacterState = "work" | "wait" | "done" | "stuck";

/** Body, lit side, shade, ink (pupils and mouth), belly, pale parts. */
export const CHARACTER_COLORS = {
  red: ["#dd3b3d", "#f47870", "#ad262f", "#4d1218", "#ffc2ba", "#ffe4de"],
  yellow: ["#f3b31a", "#ffd467", "#cb8a08", "#4c3304", "#ffe9ad", "#fff4d6"],
  green: ["#5fae1f", "#96d45c", "#3f8210", "#1b3a08", "#d2efb2", "#eaf7da"],
  teal: ["#0e95a6", "#4cc3d1", "#08697a", "#06333c", "#a9e6ee", "#d8f4f7"],
  blue: ["#2a5bdc", "#6a95f7", "#1c3eab", "#0c1a49", "#b4cdff", "#deeaff"],
  purple: ["#a56bf5", "#c9a2ff", "#7a43cc", "#2f1457", "#e6d2ff", "#f4eaff"],
  pink: ["#e85a7f", "#fa91aa", "#bb3a61", "#5a1530", "#ffc8d5", "#ffe5eb"],
  orange: ["#f07030", "#ffa06a", "#c44f16", "#5c1f08", "#ffd0b2", "#ffe9da"],
  slate: ["#74819a", "#a2adc0", "#535f75", "#1b2330", "#d2dae6", "#eaeef4"],
  brown: ["#a9674a", "#cf9271", "#7f4730", "#38190e", "#eec7a4", "#f8e6d6"],
  mint: ["#4fb79b", "#8adbc4", "#2f8a73", "#0c3b30", "#c4f0e3", "#e4f8f2"],
  navy: ["#2f5f9e", "#6593cf", "#1f4478", "#0c2140", "#b9d2f0", "#e0ebf8"],
  sky: ["#4d90d6", "#86b9ee", "#2f6aab", "#10294a", "#c2dcf6", "#e6f1fc"],
  coral: ["#f4604c", "#ff9685", "#c23f2e", "#571710", "#ffc9bf", "#ffe6e1"],
  amber: ["#dc961c", "#f7c35c", "#a66a08", "#432a04", "#ffe0a3", "#fff0d2"],
} as const;
export type CharacterColor = keyof typeof CHARACTER_COLORS;

const M = "var(--char-body)";
const L = "var(--char-lit)";
const S = "var(--char-shade)";
const K = "var(--char-ink)";
const B = "var(--char-belly)";
const P = "var(--char-pale)";
const GLASS = "#3f4d63";
const SEA = "#7cbcf5";
const GOLD = "#ffc233";
const AMBER = "#f5a623";
const LAMP = "#ffe9a3";
const GLASSY = "#b5dcf3";
const FEET = "#f59a1b";

interface Draw {
  readonly state: CharacterState | undefined;
  readonly simple: boolean;
  /** The body's shading, the belly's glow and the lamp's beam. */
  readonly round: string;
  readonly glow: string;
  readonly beam: string;
}

interface Drawing {
  readonly all: ReactNode;
  readonly fx?: ReactNode;
  /** Degrees the whole body leans at work. */
  readonly lean: number;
}

type Extra = SVGProps<SVGElement>;

/** A moving part: its class in character.css, and the point it turns on. */
const part = (cls: string, at: string | null, ...inner: ReactNode[]) =>
  createElement(
    "g",
    { className: cls, style: at ? { transformOrigin: at } : undefined },
    ...inner,
  );
const all = (...inner: ReactNode[]) => createElement(Fragment, null, ...inner);
const path = (d: string, fill: string, more?: Extra) =>
  createElement("path", { d, fill, ...more } as SVGProps<SVGPathElement>);
const line = (d: string, width: number, colour: string = M, opacity?: number) =>
  createElement("path", {
    d,
    fill: "none",
    stroke: colour,
    strokeWidth: width,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    opacity,
  });
const dot = (cx: number, cy: number, r: number, fill: string) =>
  createElement("circle", { cx, cy, r, fill });
const ring = (cx: number, cy: number, r: number, stroke: string, w: number) =>
  createElement("circle", { cx, cy, r, fill: "none", stroke, strokeWidth: w });
const oval = (
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  fill: string,
  opacity?: number,
) => createElement("ellipse", { cx, cy, rx, ry, fill, opacity });
const box = (
  x: number,
  y: number,
  width: number,
  height: number,
  rx: number,
  fill: string,
) => createElement("rect", { x, y, width, height, rx, fill });
const turn = (angle: number, x: number, y: number, ...inner: ReactNode[]) =>
  createElement("g", { transform: `rotate(${angle} ${x} ${y})` }, ...inner);
const flip = (...inner: ReactNode[]) =>
  createElement("g", { transform: "matrix(-1 0 0 1 120 0)" }, ...inner);
const edged = (colour: string, width: number): Extra => ({
  stroke: colour,
  strokeWidth: width,
  strokeLinejoin: "round",
});

/** Two side limbs: both down, both up when done, the right one up while it waits. */
function limbs(
  { state }: Draw,
  low: ReactElement,
  high: ReactElement,
  x: number,
  y: number,
) {
  if (state === "work") {
    const fin = part("c-fin", `${120 - x}px ${y}px`, low);
    return all(fin, flip(fin));
  }
  const rest = state === "done" ? high : low;
  return all(
    rest,
    state === "wait"
      ? part("c-raise", `${x}px ${y}px`, flip(high))
      : flip(rest),
  );
}

const shine = (o: Draw, d: string) =>
  o.simple ? null : line(d, 5, "#fff", 0.36);

/*
 * One face for every kind; only its place, width and size differ. A state
 * changes the mouth and, by a little, where the pupils rest: being busy is
 * told by the body, never by the eyes.
 */
function face(
  o: Draw,
  x: number,
  y: number,
  gap: number,
  size: number,
  own: { beak?: boolean; lid?: string; drop?: number } = {},
) {
  const s = o.state;
  const R = o.simple ? size * 1.1 : size;
  const look = s === "wait" ? -0.14 : s === "stuck" ? 0.16 : 0;
  const eye = (side: number) => {
    const ex = x + side * gap;
    const px = ex - side * R * 0.08;
    const py = y + look * R;
    return all(
      o.simple
        ? null
        : line(
            `M${ex - R * 0.86} ${y - R * 0.72}q${R * 0.86} ${-R * 0.86} ${R * 1.72} 0`,
            R * 0.24,
            own.lid ?? S,
            0.55,
          ),
      part(
        "c-eye",
        `${ex}px ${y}px`,
        dot(ex, y, R, "#fff"),
        dot(px, py, R * 0.55, K),
        dot(px - R * 0.17, py - R * 0.2, R * 0.17, "#fff"),
      ),
    );
  };
  if (own.beak) {
    const beak = (d: string, c: string) => path(d, c, edged(c, 2));
    return all(
      eye(-1),
      eye(1),
      s === "done"
        ? beak(`M${x - 7} ${y + 13}h14q-1 9-7 10t-7-10z`, "#c96a05")
        : null,
      beak(
        `M${x - 9} ${y + 9}q9-7 18 0-2 ${s === "done" ? "5-9 6t-9-6z" : "7-9 11-7-4-9-11z"}`,
        FEET,
      ),
    );
  }
  const m = y + (own.drop ?? 0);
  const mouth =
    s === "done"
      ? all(
          path(
            `M${x - R * 0.62} ${m + R * 0.98}h${R * 1.24}q${-R * 0.06} ${R * 0.92} ${-R * 0.62} ${R * 0.92}t${-R * 0.62} ${-R * 0.92}z`,
            K,
            edged(K, R * 0.2),
          ),
          oval(x, m + R * 1.62, R * 0.32, R * 0.18, "#ff7f93"),
        )
      : s === "stuck"
        ? line(
            `M${x - R * 0.36} ${m + R * 1.26}q${R * 0.36} ${R * 0.16} ${R * 0.72} 0`,
            R * 0.26,
            K,
          )
        : line(
            `M${x - R * 0.52} ${m + R * 1.06}q${R * 0.52} ${R * 0.6} ${R * 1.04} 0`,
            R * (o.simple ? 0.32 : 0.26),
            K,
          );
  return all(eye(-1), eye(1), mouth);
}

const KINDS = {
  boat(o) {
    const s = o.state;
    return {
      all: all(
        box(50, 8, 20, 25, 3, M),
        path("M50 21h20v12h-20z", S),
        s === "wait"
          ? part(
              "c-raise",
              "88px 48px",
              line("M88 48 93 6", 2.6, "#6b4a3a"),
              path("M93.4 5.5q9-3 14 2t13 1q-4 7-3 13-9 3-14-2t-12 0z", M),
            )
          : null,
        path("M27 62 35 35Q36.5 30 42 30H78Q83.5 30 85 35L93 62z", P),
        path(
          "M41 37H79Q81 37 81.5 39L84 51.5Q84.4 54 82 54H38Q35.6 54 36 51.5L38.5 39Q39 37 41 37z",
          GLASS,
        ),
        line("M60 37V54", 1.8, "#8d98aa"),
        path(
          "M10.5 68Q10.5 61.5 17 60.5 60 53 103 60.5 109.5 61.5 109.5 68C108 93 96 114 78 114H42C24 114 12 93 10.5 68z",
          o.round,
        ),
        path(
          "M17.5 91Q60 102 102.5 91C97 105 89 114 78 114H42C31 114 23 105 17.5 91z",
          S,
          { opacity: 0.85 },
        ),
        shine(o, "M20 72Q22 67.5 29 66.5"),
        face(o, 60, 78, 15.5, 10.4),
      ),
      fx:
        s === "work"
          ? all(
              part("c-puff", null, dot(0, 0, 7, "#aab1bd")),
              part("c-puff p2", null, dot(0, 0, 7, "#b9bfca")),
              part("c-puff p3", null, dot(0, 0, 7, "#c6cbd4")),
              part(
                "c-wave",
                null,
                line("M2 107q8-5 15 0t15 0M8 116q9-5 17 0t17 0 17 0", 4.5, SEA),
              ),
            )
          : null,
      lean: 5,
    };
  },
  whale(o) {
    const s = o.state;
    const fin = part(
      "c-fin",
      "29px 88px",
      path("M27 80Q13 86 10.5 98 10.5 103.5 17 103 28 101 35 93z", M),
      path("M10.5 98Q10.5 103.5 17 103 28 101 35 93 24 98 10.5 98z", S, {
        opacity: 0.55,
      }),
    );
    const high = (cls: string) =>
      part(
        cls,
        "28px 76px",
        path("M22 76Q9 70 3 55 3 49 9 49 22 53 33 68z", M),
        path("M3 55Q3 49 9 49 22 53 33 68 18 58 3 55z", L, { opacity: 0.5 }),
      );
    return {
      all: all(
        s === "work"
          ? null
          : all(
              path(
                "M60 38Q58 27 50 25 41 23 41 16 48 10 55 14.5 59 17.5 60 23 61 17.5 65 14.5 72 10 79 16 79 23 70 25 62 27 60 38z",
                L,
              ),
              line("M60 40V28", 4.5, L),
            ),
        s === "done" ? high("c-up") : fin,
        flip(
          s === "done" ? high("c-up") : s === "wait" ? high("c-raise") : fin,
        ),
        path(
          "M19 75C19 49 37 34 60 34S101 49 101 75C101 98 84 109 60 109S19 98 19 75z",
          o.round,
        ),
        path("M28.5 98Q60 82 91.5 98 80 109 60 109T28.5 98z", B),
        shine(o, "M30 58Q34 49 43 45"),
        face(o, 60, 70, 17, 10.4),
      ),
      fx:
        s === "work"
          ? all(
              part(
                "c-spray",
                "60px 38px",
                path(
                  "M57 38Q58 24 48 18 38 14 40 6 47 2 53 7 57 0 63 4 68-1 73 6 82 2 82 10 79 17 71 18 62 24 63 38z",
                  SEA,
                ),
              ),
              part("c-drop", null, oval(33, 16, 2.6, 4, SEA)),
              part("c-drop p2", null, oval(88, 18, 2.6, 4, SEA)),
              part(
                "c-wave",
                null,
                line("M0 104q8-5 15 0t15 0M4 114q9-5 17 0t17 0", 4.5, SEA),
              ),
            )
          : null,
      lean: 7,
    };
  },
  octopus(o) {
    const s = o.state;
    const up = s === "done";
    const arm = (d: string, i: number, at: string) =>
      part(`c-arm a${i}`, at, line(d, 12));
    return {
      all: all(
        up
          ? line("M32 76Q8 72 7 44", 12)
          : arm("M34 74Q26 88 13 85", 2, "34px 74px"),
        s === "wait" || up
          ? part(
              "c-raise",
              "90px 76px",
              line(up ? "M88 76Q112 72 113 44" : "M88 78Q111 74 112 34", 12),
            )
          : arm("M86 74Q94 88 107 85", 1, "86px 74px"),
        arm("M42 80Q39 96 28 101", 3, "42px 80px"),
        arm("M78 80Q81 96 92 101", 4, "78px 80px"),
        arm("M53 84Q53 99 48 107", 5, "53px 84px"),
        arm("M67 84Q67 99 72 107", 6, "67px 84px"),
        path(
          "M60 11C83 11 98 28 98 49 98 60 93 65 92 73 91 86 78 91 60 91S29 86 28 73C27 65 22 60 22 49 22 28 37 11 60 11z",
          o.round,
        ),
        o.simple ? oval(60, 86, 15, 8, B, 0.55) : oval(60, 84, 24, 15, o.glow),
        shine(o, "M34 37Q37 28 45 24"),
        face(o, 60, 54, 17, 10.4),
      ),
      fx:
        s === "work"
          ? part(
              "c-buzz",
              null,
              line(
                "M4 70q2-7 8-10M0 64q3-9 9-13M2 104q-2-7 1-12M116 100q3-5 2-11M111 105q4-1 7-6",
                2.6,
                L,
              ),
            )
          : null,
      lean: 7,
    };
  },
  crab(o) {
    const legs = line(
      "M29 74Q17 74 13 85M31 82Q20 84 18 96M38 88Q30 92 30 102",
      6.5,
      S,
    );
    // A claw is two halves on one hinge, so it can snap.
    const claw = (cls: string) =>
      part(
        cls,
        "31px 60px",
        line("M31 60Q20 56 23 44", 8, S),
        part(
          "c-pinch",
          "26px 44px",
          path(
            "M43 25Q48 37 41 46 36 52 27 50L25 41 31 36Q38 32 43 25z",
            M,
            edged(M, 2.4),
          ),
        ),
        path(
          "M33 14.5Q19 12 11.5 24 6.5 38 15 47 23 54 33 50.5 37 48.5 37 45L29 37Q32 28 34.5 16.5z",
          o.round,
          edged(M, 1.6),
        ),
      );
    return {
      all: all(
        legs,
        flip(legs),
        claw("c-claw"),
        flip(claw("c-claw is-right")),
        oval(60, 70, 37, 27, o.round),
        path("M35 85.5Q60 95 85 85.5 77 94.5 60 94.5T35 85.5z", B, {
          opacity: 0.9,
        }),
        shine(o, "M33 62Q36 54 44 51"),
        face(o, 60, 67, 15.5, 10),
      ),
      fx:
        o.state === "work"
          ? part(
              "c-snap",
              null,
              line(
                "M44 10 47 3M50 13 56 8M53 20 60 18M92 6 90 0M98 8 100 1M104 13 109 8",
                3.4,
                GOLD,
              ),
            )
          : null,
      lean: 8,
    };
  },
  lighthouse(o) {
    const s = o.state;
    return {
      all: all(
        s === "work"
          ? part("c-beam", "76px 38px", path("M76 34 128 16V62z", o.beam))
          : null,
        box(44, 31, 32, 18, 2, LAMP),
        dot(60, 41, 7.5, "#fff8dc"),
        line("M50 33V47M70 33V47", 2.2, AMBER),
        dot(60, 11, 4.2, "#e08a12"),
        path("M42 30Q42 14 60 14T78 30z", AMBER),
        box(38, 27.5, 44, 5.5, 2.7, "#e08a12"),
        path("M36 54H84L91 104H29z", o.round),
        box(31.5, 45, 57, 12, 4, S),
        box(25, 101, 70, 13, 4, S),
        o.simple ? null : path("M74 57H82.5L89 101H78z", S, { opacity: 0.35 }),
        face(o, 60, 73, 12.8, 9.4),
      ),
      fx:
        s === "wait"
          ? part("c-snap", null, line("M86 14 92 5M92 21 101 14", 4, GOLD))
          : null,
      lean: 7,
    };
  },
  submarine(o) {
    const wait = o.state === "wait";
    return {
      all: all(
        part(
          "c-spin",
          "24px 76px",
          path(
            "M22 72Q4 66 7 52 20 48 27 66zM22 80Q4 86 7 100 20 104 27 86z",
            S,
            edged(S, 3),
          ),
        ),
        part(
          wait ? "c-raise" : "c-scope",
          "62px 44px",
          line(wait ? "M62 44V14Q62 8 68 8H76" : "M62 44V24Q62 18 68 18H76", 9),
          dot(79, wait ? 8 : 18, 7, S),
          dot(80.5, wait ? 8 : 18, 4, GLASS),
        ),
        path("M42 50 45 38Q46 34 50 34H78Q82 34 83 38L87 50z", S),
        oval(64, 76, 50, 32, o.round),
        path(
          "M18.5 88Q64 103 109.5 88C102 100 84 108 64 108S26 100 18.5 88z",
          S,
          { opacity: 0.8 },
        ),
        o.simple ? null : dot(29, 74, 8, S),
        o.simple ? null : dot(29, 74, 5.2, LAMP),
        shine(o, "M32 58Q38 52 46 50"),
        face(o, 72, 72, 15.5, 10.2),
      ),
      fx:
        o.state === "work"
          ? all(
              part("c-drop up", null, dot(6, 42, 4, SEA)),
              part("c-drop up p2", null, dot(16, 34, 3, SEA)),
              part("c-wave", null, line("M4 114q9-5 17 0t17 0", 4.5, SEA)),
            )
          : null,
      lean: 5,
    };
  },
  gull(o) {
    const low = all(
      path("M33 50Q14 60 9 84 10 92 19 90 36 84 41 64z", M),
      path("M9 84Q10 92 19 90 36 84 41 64 30 80 9 84z", S, { opacity: 0.5 }),
    );
    const high = all(
      path("M34 66Q10 58 4 34 6 26 14 29 32 36 40 54z", M),
      path("M4 34Q6 26 14 29 32 36 40 54 22 44 4 34z", L, { opacity: 0.5 }),
    );
    return {
      all: all(
        line("M49 94V108M43 110H55M71 94V108M65 110H77", 5.5, "#e8890c"),
        path(
          "M60 8C81 8 89 24 90 46 93 72 90 98 60 98S27 72 30 46C31 24 39 8 60 8z",
          P,
          edged(B, 2.4),
        ),
        path("M31.5 78Q60 90 88.5 78 85 97 60 97T31.5 78z", B),
        limbs(o, low, high, 84, 58),
        o.simple ? null : line("M42 28Q45 21 51 18", 5, "#fff", 0.8),
        face(o, 60, 40, 15, 10.4, { beak: true, lid: B }),
      ),
      fx:
        o.state === "work"
          ? part(
              "c-buzz",
              null,
              line("M2 52q-3 8-1 15M118 52q3 8 1 15", 2.8, L),
            )
          : null,
      lean: 6,
    };
  },
  buoy(o) {
    const s = o.state;
    return {
      all: all(
        part(
          s === "wait" ? "c-raise" : "c-top",
          "60px 38px",
          ring(60, s === "wait" ? 13 : 17, 9.5, S, 7),
          box(54, 25, 12, 13, 2, S),
        ),
        path("M44 34H76Q80 34 81 38L95 90H25L39 38Q40 34 44 34z", o.round),
        path("M36.5 47H83.5L87.3 61H32.7zM29 76H91L95 91H25z", P),
        path(
          "M12 90Q12 85 18 85H102Q108 85 108 90C106 106 90 115 60 115S14 106 12 90z",
          M,
        ),
        path("M15 100Q60 110 105 100 96 115 60 115T15 100z", S, {
          opacity: 0.85,
        }),
        shine(o, "M20 93Q21 91 26 91"),
        face(o, 60, 66, 14.5, 10),
      ),
      fx:
        s === "work"
          ? part(
              "c-wave",
              null,
              line(
                "M-2 108q8-5 15 0t15 0M4 118q9-5 17 0t17 0 17 0 17 0",
                4.5,
                SEA,
              ),
            )
          : s === "wait"
            ? part(
                "c-snap",
                null,
                line("M82 14 89 9M84 23H93M38 14 31 9M36 23H27", 3.6, GOLD),
              )
            : null,
      lean: 6,
    };
  },
  anchor(o) {
    const s = o.state;
    const tip = path("M6 84 12 58 34 76z", M, edged(M, 6));
    return {
      all: all(
        ring(60, 16, 10, M, 8),
        path("M52 26H68L70 62H50z", M),
        part(
          s === "wait" ? "c-raise" : "c-bar",
          "60px 40px",
          turn(
            s === "wait" ? -16 : s === "stuck" ? 5 : 0,
            60,
            40,
            box(26, 34, 68, 13, 6.5, S),
          ),
        ),
        tip,
        flip(tip),
        line("M20 80Q30 103 60 103T100 80", 16),
        line("M22 88Q34 108 60 108T98 88", 5, S, 0.7),
        path(
          "M60 50C78 50 88 62 88 80 88 96 77 104 60 104S32 96 32 80C32 62 42 50 60 50z",
          o.round,
        ),
        shine(o, "M40 68Q42 62 47 59"),
        face(o, 60, 76, 14, 10),
      ),
      fx:
        s === "work"
          ? all(
              part("c-drop up", null, dot(16, 48, 3.6, SEA)),
              part("c-drop up p2", null, dot(104, 42, 3, SEA)),
              part("c-wave", null, line("M-2 114q8-5 15 0t15 0", 4.5, SEA)),
            )
          : null,
      lean: 7,
    };
  },
  turtle(o) {
    const low = path("M30 78Q8 78 5 90 8 100 20 98 34 96 42 90z", L);
    const high = path("M32 82Q10 74 4 54 8 45 17 50 32 58 42 72z", L);
    const foot = path("M40 90Q22 94 22 108 27 115 37 112 48 106 52 98z", L);
    return {
      all: all(
        foot,
        flip(foot),
        limbs(o, low, high, 86, 80),
        path(
          "M13 76C13 36 35 14 60 14S107 36 107 76Q107 82 101 82H19Q13 82 13 76z",
          S,
        ),
        o.simple
          ? null
          : path(
              "M46 21Q60 16 74 21L70 34H50zM40 24 45 37 32 52 20 48Q26 32 40 24zM80 24 75 37 88 52 100 48Q94 32 80 24zM17 55 28 59 28 74H17Q16 64 17 55zM103 55 92 59 92 74H103Q104 64 103 55z",
              M,
              { opacity: 0.55 },
            ),
        oval(60, 72, 34, 33, o.round),
        path("M29 85Q60 98 91 85 82 105 60 105T29 85z", B, { opacity: 0.55 }),
        shine(o, "M35 60Q38 53 45 49"),
        face(o, 60, 70, 15.5, 10.4),
      ),
      fx:
        o.state === "work"
          ? part(
              "c-wave",
              null,
              line("M-3 112q8-5 15 0t15 0M88 114q8-5 15 0t15 0", 4.5, SEA),
            )
          : null,
      lean: 6,
    };
  },
  jellyfish(o) {
    const s = o.state;
    const up = s === "done";
    const arm = (d: string, i: number, at: string) =>
      part(`c-arm a${i}`, at, line(d, 9));
    return {
      all: all(
        up
          ? line("M24 66Q4 60 6 38", 9)
          : arm("M26 70Q18 80 25 88T22 106", 1, "26px 70px"),
        arm("M49 70Q42 81 49 90T46 110", 2, "49px 70px"),
        arm("M71 70Q78 81 71 90T74 110", 3, "71px 70px"),
        up
          ? line("M96 66Q116 60 114 38", 9)
          : s === "wait"
            ? part("c-raise", "94px 68px", line("M94 68Q115 62 113 32", 9))
            : arm("M94 70Q102 80 95 88T98 106", 4, "94px 70px"),
        path(
          "M10 66C10 31 32 10 60 10S110 31 110 66Q110 78 101 78 94 78 91 72 88 79 80 79T70 73Q68 80 60 80T50 73Q48 79 40 79T29 72Q26 78 19 78 10 78 10 66z",
          o.round,
        ),
        path(
          "M10.5 62Q60 78 109.5 62 111 78 101 78 94 78 91 72 88 79 80 79T70 73Q68 80 60 80T50 73Q48 79 40 79T29 72Q26 78 19 78 9 78 10.5 62z",
          B,
          { opacity: 0.6 },
        ),
        shine(o, "M27 40Q31 30 41 25"),
        face(o, 60, 45, 17, 10.4),
      ),
      fx:
        s === "work"
          ? all(
              part("c-drop up", null, dot(6, 26, 3.6, SEA)),
              part("c-drop up p2", null, dot(113, 20, 3, SEA)),
            )
          : null,
      lean: 6,
    };
  },
  starfish(o) {
    const s = o.state;
    const arm = (angle: number, cls = "c-ray") =>
      part(
        cls,
        "60px 63px",
        turn(
          angle,
          60,
          63,
          path("M41 56 54 14Q60 4 66 14L79 56 60 72z", M, edged(M, 7)),
          o.simple
            ? null
            : all(
                dot(60, 13, 2.8, B),
                dot(60, 22, 3.6, B),
                dot(60, 32.5, 4.2, B),
              ),
        ),
      );
    const left = s === "done" ? 306 : s === "stuck" ? 278 : 288;
    const right =
      s === "done" ? 54 : s === "wait" ? 50 : s === "stuck" ? 82 : 72;
    return {
      all: all(
        arm(144),
        arm(216),
        arm(left),
        arm(right, s === "wait" ? "c-raise" : undefined),
        arm(0),
        oval(60, 64, 29, 26, M),
        o.simple
          ? null
          : path("M36 78Q60 92 84 78 78 90 60 90T36 78z", S, {
              opacity: 0.35,
            }),
        face(o, 60, 60, 15.5, 10.4),
      ),
      fx:
        s === "work"
          ? part(
              "c-buzz",
              null,
              line("M18 26q4-9 12-13M104 26q-4-9-12-13", 2.8, L),
            )
          : null,
      lean: 8,
    };
  },
  penguin(o) {
    const low = all(
      path("M30 52Q12 66 7 86 9 94 18 91 32 84 38 74z", M),
      path("M7 86Q9 94 18 91 32 84 38 74 24 86 7 86z", S, { opacity: 0.6 }),
    );
    const high = all(
      path("M32 64Q10 54 5 32 8 24 16 28 32 38 40 54z", M),
      path("M5 32Q8 24 16 28 32 38 40 54 22 44 5 32z", L, { opacity: 0.5 }),
    );
    return {
      all: all(
        limbs(o, low, high, 86, 60),
        oval(42, 109, 15, 6.5, FEET),
        oval(78, 109, 15, 6.5, FEET),
        path(
          "M60 8C84 8 94 28 95 54 99 88 88 108 60 108S21 88 25 54C26 28 36 8 60 8z",
          o.round,
        ),
        path(
          "M60 58C78 58 86 68 86 82 86 98 76 106 60 106S34 98 34 82C34 68 42 58 60 58z",
          P,
        ),
        shine(o, "M34 30Q37 22 45 17"),
        face(o, 60, 41, 16, 10.4, { beak: true }),
      ),
      fx:
        o.state === "work"
          ? part(
              "c-buzz",
              null,
              line("M4 104q-3-5-1-10M116 104q3-5 1-10", 2.8, L),
            )
          : null,
      lean: 6,
    };
  },
  walrus(o) {
    const low = all(
      path("M30 84Q8 86 3 104 6 114 22 113 40 110 48 98z", M),
      path("M3 104Q6 114 22 113 40 110 48 98 28 106 3 104z", S, {
        opacity: 0.6,
      }),
    );
    const high = all(
      path("M34 86Q10 76 5 52 9 43 19 48 36 58 46 76z", M),
      path("M5 52Q9 43 19 48 36 58 46 76 26 64 5 52z", L, { opacity: 0.5 }),
    );
    return {
      all: all(
        path(
          "M60 8C88 8 96 32 97 58L101 100Q100 112 60 112T19 100L23 58C24 32 32 8 60 8z",
          o.round,
        ),
        limbs(o, low, high, 82, 84),
        shine(o, "M36 26Q39 19 46 15"),
        path(
          "M44 66H54L52 88Q49 94 46 88zM66 66H76L74 88Q71 94 68 88z",
          "#fff8ea",
          edged("#fff8ea", 2),
        ),
        o.simple
          ? null
          : line("M36 58 24 54M36 64 23 65M84 58 96 54M84 64 97 65", 2.4, B),
        path(
          "M60 53Q68 48 77 51 86 56 83 65 78 74 60 73 42 74 37 65 34 56 43 51 52 48 60 53z",
          B,
        ),
        oval(60, 53, 5.6, 3.8, K),
        face(o, 60, 40, 16, 10.2, { drop: 9 }),
      ),
      fx:
        o.state === "work"
          ? part(
              "c-wave",
              null,
              line("M-3 118q8-5 15 0t15 0M88 118q8-5 15 0t15 0", 4.5, SEA),
            )
          : null,
      lean: 6,
    };
  },
  container(o) {
    const s = o.state;
    const corner = (x: number, y: number) =>
      all(
        box(x, y, 17, 15, 4, S),
        o.simple ? null : box(x + 5, y + 4.5, 7, 6, 2, K),
      );
    return {
      all: all(
        s === "work"
          ? line("M60-10V2M60 2 16 26M60 2 104 26", 3, "#8791a3")
          : null,
        box(8, 28, 104, 74, 6, o.round),
        line("M24 40V92M36 40V92M84 40V92M96 40V92", 5.5, S, 0.5),
        o.simple
          ? null
          : line(
              "M48 40V46M60 40V46M72 40V46M48 90V92M60 90V92M72 90V92",
              5.5,
              S,
              0.5,
            ),
        box(10, 90, 100, 10, 3, S),
        part(
          s === "wait" ? "c-raise" : "c-lid",
          "12px 33px",
          turn(
            s === "wait" ? -13 : s === "done" ? -7 : 0,
            12,
            33,
            box(10, 28, 100, 10, 3, S),
            corner(4, 24),
            corner(99, 24),
          ),
        ),
        corner(4, 91),
        corner(99, 91),
        face(o, 60, 62, 16, 10.8),
      ),
      lean: 4,
    };
  },
  helmet(o) {
    const s = o.state;
    const ear = all(oval(15, 58, 9, 16, S), oval(14, 58, 5, 10.5, L));
    const knob = s === "wait" ? -7 : 0;
    return {
      all: all(
        ear,
        flip(ear),
        part(
          s === "wait" ? "c-raise" : "c-knob",
          "60px 20px",
          box(49, 7 + knob, 22, 14 - knob, 4, S),
        ),
        dot(60, 56, 43, o.round),
        path("M22 90Q60 80 98 90L104 104Q100 116 60 116T16 104z", M),
        path("M17 102Q60 113 103 102 100 116 60 116T17 102z", S, {
          opacity: 0.8,
        }),
        o.simple
          ? null
          : all(
              dot(28, 98, 3.4, L),
              dot(49, 101.5, 3.4, L),
              dot(71, 101.5, 3.4, L),
              dot(92, 98, 3.4, L),
            ),
        shine(o, "M28 38Q32 29 41 24"),
        dot(60, 57, 32.5, S),
        dot(60, 57, 27, GLASSY),
        o.simple
          ? null
          : path("M39 45Q44 36 54 33L44 52z", "#fff", { opacity: 0.5 }),
        face(o, 60, 54, 13.2, 9.8, { lid: "#7fb0d2" }),
      ),
      fx:
        s === "work"
          ? all(
              part("c-drop up", null, dot(94, 4, 5, SEA)),
              part("c-drop up p2", null, dot(107, 14, 3.4, SEA)),
              part("c-drop up p3", null, dot(85, -5, 3, SEA)),
            )
          : s === "wait"
            ? part(
                "c-snap",
                null,
                line(
                  "M84 6 91 0M92 15 101 11M36 6 29 0M28 15 19 11",
                  3.6,
                  GOLD,
                ),
              )
            : null,
      lean: 5,
    };
  },
  seahorse(o) {
    const s = o.state;
    const high = s === "wait" || s === "done";
    const fin = all(
      path(
        high
          ? "M40 74Q12 66 9 44 13 37 21 42 36 48 46 64z"
          : "M40 62Q17 54 11 67 8 78 17 86 28 92 44 82z",
        S,
      ),
      o.simple
        ? null
        : line(
            high
              ? "M20 50Q29 62 38 68"
              : "M20 70Q29 69 38 71M21 79Q30 79 38 76",
            2.4,
            L,
            0.7,
          ),
    );
    return {
      all: all(
        path(
          "M62 6Q55 0 49 8 38 5 37 16 27 17 30 28 22 33 28 42 24 51 33 56L58 44z",
          S,
        ),
        part(s === "wait" ? "c-raise" : "c-fin", "42px 72px", fin),
        line("M60 92Q53 110 68 112 83 111 80 99 73 92 69 101", 9.5),
        path(
          "M44 46C32 62 34 84 50 96 60 102 74 98 80 86 86 72 80 60 74 52z",
          M,
        ),
        path(
          "M62 58C56 70 58 84 66 93 74 92 79 86 81 80 84 70 80 60 76 55z",
          B,
        ),
        o.simple ? null : line("M61 69H81M61 78H80M64 87H76", 2.2, L),
        line("M80 42H101", 15),
        oval(105, 42, 4.5, 8.5, S),
        oval(63, 34, 28, 26, o.round),
        shine(o, "M42 26Q45 19 52 15"),
        face(o, 66, 33, 14, 10),
      ),
      fx:
        s === "work"
          ? all(
              part("c-drop up", null, dot(104, 22, 3.6, SEA)),
              part("c-drop up p2", null, dot(113, 14, 2.8, SEA)),
            )
          : null,
      lean: 6,
    };
  },
  seal(o) {
    const low = all(
      path("M34 74Q12 84 4 102 6 112 20 111 40 108 48 96z", M),
      path("M4 102Q6 112 20 111 40 108 48 96 28 106 4 102z", S, {
        opacity: 0.55,
      }),
    );
    const high = all(
      path("M36 84Q12 74 6 50 10 41 20 46 36 56 46 74z", M),
      path("M6 50Q10 41 20 46 36 56 46 74 26 62 6 50z", L, { opacity: 0.5 }),
    );
    return {
      all: all(
        path(
          "M60 10C85 10 95 32 95 56 95 78 101 92 98 102 94 111 78 112 60 112S26 111 22 102C19 92 25 78 25 56 25 32 35 10 60 10z",
          o.round,
        ),
        path("M60 74C78 74 88 86 89 110Q60 114 31 110C32 86 42 74 60 74z", B, {
          opacity: 0.8,
        }),
        limbs(o, low, high, 82, 80),
        shine(o, "M37 28Q40 20 48 16"),
        o.simple
          ? null
          : line(
              "M38 58 25 55M38 64 26 67M82 58 95 55M82 64 94 67",
              2.4,
              K,
              0.6,
            ),
        oval(60, 55, 7, 5, K),
        face(o, 60, 42, 16.5, 10.2, { drop: 8 }),
      ),
      fx:
        o.state === "work"
          ? part(
              "c-ball",
              null,
              dot(60, 1, 8.5, "#ff7a59"),
              path("M52.5-2.5Q60 2 67.5-2.5 66-7.5 60-7.5T52.5-2.5z", "#fff", {
                opacity: 0.55,
              }),
            )
          : null,
      lean: 5,
    };
  },
  crane(o) {
    const s = o.state;
    const up = s === "wait" ? -13 : s === "stuck" ? 9 : s === "done" ? -6 : 0;
    return {
      all: all(
        part(
          s === "wait" ? "c-raise" : "c-boom",
          "70px 56px",
          turn(
            up,
            70,
            56,
            line("M68 56 102 12", 7),
            o.simple
              ? line("M78 70 104 14", 5.5)
              : line("M80 72 105 14M78 46 88 54M86 35 95 40M95 25 100 29", 4),
            dot(103, 13, 6.5, S),
          ),
        ),
        s === "wait"
          ? null
          : part(
              "c-hook",
              "106px 16px",
              line("M106 16V44", 2.8, S),
              box(99, 42, 14, 10, 3, GOLD),
              line("M106 53V57Q112 60 110 65 106 70 101 65", 4.2, S),
            ),
        box(28, 18, 24, 14, 4, GOLD),
        path("M20 28H64Q72 28 74 36L82 86H12V36Q12 28 20 28z", o.round),
        box(19, 36, 50, 40, 7, GLASSY),
        box(5, 82, 86, 18, 7, S),
        path(
          o.simple
            ? "M28 84H40L33 98H21zM58 84H70L63 98H51z"
            : "M22 85H32L26 97H16zM44 85H54L48 97H38zM66 85H76L70 97H60z",
          GOLD,
        ),
        box(9, 99, 26, 14, 4, M),
        box(61, 99, 26, 14, 4, M),
        face(o, 44, 53, 13.5, 9.8, { lid: "#7fb0d2" }),
      ),
      fx:
        s === "work"
          ? part("c-buzz", null, line("M114 34 120 30M116 44H122", 2.8, L))
          : null,
      lean: 3,
    };
  },
  lifebuoy(o) {
    const s = o.state;
    const at = (degrees: number, r: number) => {
      const a = (degrees * Math.PI) / 180;
      return `${(60 + r * Math.cos(a)).toFixed(2)} ${(62 + r * Math.sin(a)).toFixed(2)}`;
    };
    const band = (degrees: number) =>
      path(
        `M${at(degrees - 12, 50)}A50 50 0 0 1 ${at(degrees + 12, 50)}L${at(degrees + 17, 18)}A18 18 0 0 0 ${at(degrees - 17, 18)}z`,
        P,
      );
    return {
      all: all(
        s === "wait"
          ? part(
              "c-raise",
              "98px 36px",
              line("M98 34Q112 28 111 10", 5, "#d9b98a"),
              ring(110, 4, 5.5, "#d9b98a", 4.5),
            )
          : null,
        path(
          "M60 12A50 50 0 1 1 59.99 12zM60 45A17 17 0 1 0 60.01 45z",
          o.round,
        ),
        band(32),
        band(148),
        band(215),
        band(325),
        o.simple ? null : line("M60 45A17 17 0 1 0 60.01 45z", 2.4, S, 0.5),
        shine(o, "M16 57Q17 50 20 44"),
        path("M22 93Q60 118 98 93 84 112 60 112T22 93z", S, { opacity: 0.35 }),
        face(o, 60, 26, 15, 10),
      ),
      fx:
        s === "work"
          ? part(
              "c-wave",
              null,
              line("M-3 106q8-5 15 0t15 0M2 116q9-5 17 0t17 0", 4.5, SEA),
            )
          : null,
      lean: 9,
    };
  },
} satisfies Record<string, (o: Draw) => Drawing>;
export type CharacterKind = keyof typeof KINDS;
export const CHARACTER_KINDS = Object.keys(KINDS) as CharacterKind[];

/**
 * The middle of each body as the eye sees it and the side of the square it
 * stands in, without smoke, waves or light: every size and state shares it, so
 * nothing shifts between them.
 */
const PLACE: Record<CharacterKind, readonly [number, number, number]> = {
  boat: [60, 66, 118],
  whale: [60, 65.3, 109],
  octopus: [60, 62, 116],
  crab: [60, 59.3, 111],
  lighthouse: [60, 64.4, 118],
  submarine: [60, 64.8, 111.3],
  gull: [60, 59.6, 110.9],
  buoy: [60, 66.6, 125.2],
  anchor: [60, 62.6, 121.4],
  turtle: [60, 64.6, 122.9],
  jellyfish: [60, 59.5, 117],
  starfish: [60, 60.6, 110.2],
  penguin: [60, 63.1, 119.6],
  walrus: [60, 64, 124.2],
  container: [60, 65, 126.1],
  helmet: [60, 63.3, 127.4],
  seahorse: [58.8, 58.2, 117.2],
  seal: [60, 64.6, 120.7],
  crane: [56, 62.1, 116.2],
  lifebuoy: [60, 61.9, 116.8],
};

function viewBox(kind: CharacterKind, room: number): string {
  const [x, y, side] = PLACE[kind];
  const size = side * room;
  return [x - size / 2, y - size / 2, size, size]
    .map((value) => Math.round(value * 100) / 100)
    .join(" ");
}

/** The colour's parts, as the custom properties the drawings paint with. */
export function characterColors(color: CharacterColor): Record<string, string> {
  const [body, lit, shade, ink, belly, pale] = CHARACTER_COLORS[color];
  return {
    "--char-body": body,
    "--char-lit": lit,
    "--char-shade": shade,
    "--char-ink": ink,
    "--char-belly": belly,
    "--char-pale": pale,
  };
}

/** The small flat one: outline and face alone. */
export function drawSmall(kind: CharacterKind) {
  const o = { state: undefined, simple: true, round: M, glow: M, beam: M };
  return { viewBox: viewBox(kind, 1), content: KINDS[kind](o).all };
}

const spark = (x: number, y: number, r: number, i: number) =>
  part(
    `c-spark s${i}`,
    `${x}px ${y}px`,
    path(
      `M${x} ${y - r}q${r * 0.2} ${r * 0.8} ${r} ${r}q${-r * 0.8} ${r * 0.2} ${-r} ${r}q${-r * 0.2} ${-r * 0.8} ${-r} ${-r}q${r * 0.8} ${-r * 0.2} ${r} ${-r}z`,
      GOLD,
    ),
  );

/** The large one, with its shading and what a state adds. `id` parts one drawing's gradients from another's. */
export function drawLarge(
  kind: CharacterKind,
  state: CharacterState | undefined,
  id: string,
) {
  const o: Draw = {
    state,
    simple: false,
    round: `url(#${id}-round)`,
    glow: `url(#${id}-glow)`,
    beam: `url(#${id}-beam)`,
  };
  const { all: body, fx, lean } = (KINDS[kind] as (o: Draw) => Drawing)(o);
  const [x, y] = PLACE[kind];
  const angle =
    state === "work"
      ? lean
      : state === "wait"
        ? -lean * 0.8
        : state === "stuck"
          ? -lean * 0.6
          : 0;
  const stop = (offset: number, stopColor: string, stopOpacity?: number) =>
    createElement("stop", { offset, stopColor, stopOpacity });
  return {
    viewBox: viewBox(kind, state ? 1.16 : 1.04),
    content: all(
      createElement(
        "defs",
        null,
        // A light from the upper left, shared by every kind.
        createElement(
          "radialGradient",
          { id: `${id}-round`, cx: 0.36, cy: 0.26, r: 0.86 },
          stop(0, L),
          stop(0.42, M),
          stop(0.72, M),
          stop(1, S),
        ),
        createElement(
          "radialGradient",
          { id: `${id}-glow` },
          stop(0, B, 0.75),
          stop(1, B, 0),
        ),
        createElement(
          "linearGradient",
          { id: `${id}-beam`, x1: 0, x2: 1 },
          stop(0, "#ffd86b", 0.9),
          stop(1, "#ffd86b", 0),
        ),
      ),
      state === "done"
        ? part(
            "c-ground",
            "60px 118px",
            oval(60, 118, 27, 4.2, "#8b95a8", 0.34),
          )
        : null,
      turn(
        angle,
        x,
        y,
        part("c-all", "60px 112px", body),
        state === "work" ? fx : null,
      ),
      state === "wait" ? fx : null,
      state === "done"
        ? all(spark(2, 24, 6, 1), spark(116, -3, 8, 2), spark(123, 20, 5, 3))
        : null,
    ),
  };
}
