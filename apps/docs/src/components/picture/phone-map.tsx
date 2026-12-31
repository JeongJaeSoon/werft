import {
  type CSSProperties,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Locale } from "@/lib/i18n";
import {
  endsOf,
  GROUPS,
  type GroupId,
  WIRES,
  type WireKind,
} from "@/lib/picture/map";
import type { PartId, Text } from "@/lib/picture/parts";
import { phoneRoutes, type Rect } from "@/lib/picture/phone-routes";
import { type ViewId, viewOf } from "@/lib/picture/views";
import { WIRE_KINDS, WORDS } from "@/lib/picture/words";
import { PartLabel, WireKey, Wires } from "./parts";

const UPKEEP: PartId[] = ["reconciler", "cron", "metrics", "prepull"];

/** The view's map for a phone: only the parts it needs, stacked by zone. */
export function PhoneMap({
  lang,
  view: viewId,
  step,
  onPick,
}: {
  lang: Locale;
  view: ViewId;
  step?: number;
  onPick: (id: PartId) => void;
}) {
  const name = useId();
  const map = useRef<HTMLDivElement>(null);
  const [drawing, setDrawing] = useState<{
    width: number;
    height: number;
    paths: [number, string][];
  }>();

  const view = viewOf(viewId);
  const picked = step === undefined ? undefined : view.steps[step];
  const wires = picked?.wires ?? view.main;
  const active = new Set<PartId>([
    ...endsOf(wires),
    ...(picked?.parts ?? []),
    ...(!picked && viewId === "install"
      ? view.steps.flatMap((one) => one.parts ?? [])
      : []),
    ...(!picked && viewId === "work" ? (["slack"] as const) : []),
  ]);
  const kinds = (Object.keys(WIRE_KINDS) as WireKind[]).filter((kind) =>
    wires.some((index) => (WIRES[index]?.kind ?? "one-way") === kind),
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: the wires are drawn over what this view and step have laid out
  useLayoutEffect(() => {
    const root = map.current;
    if (!root) return;
    const draw = () => {
      const { left, top, width, height } = root.getBoundingClientRect();
      const rectOf = (box: DOMRect): Rect => ({
        left: box.left - left,
        top: box.top - top,
        right: box.right - left,
        bottom: box.bottom - top,
      });
      const titles = [...root.querySelectorAll(".pic-phone-zone > h4")].map(
        (title) => {
          const words = document.createRange();
          words.selectNodeContents(title);
          return rectOf(words.getBoundingClientRect());
        },
      );
      const parts = new Map(
        [...root.querySelectorAll<HTMLElement>("[data-part]")].map((button) => [
          button.dataset.part as PartId,
          rectOf(button.getBoundingClientRect()),
        ]),
      );
      setDrawing({
        width,
        height,
        paths: phoneRoutes({
          parts,
          titles,
          width,
          wires,
          main: picked ? undefined : viewId,
        }),
      });
    };
    const watch = new ResizeObserver(draw);
    watch.observe(root);
    return () => watch.disconnect();
  }, [viewId, step, lang]);

  const button = (id: PartId, wide = false, style?: CSSProperties) => (
    <button
      key={id}
      type="button"
      className="pic-phone-part"
      data-part={id}
      data-wide={wide || undefined}
      style={style}
      onClick={() => onPick(id)}
    >
      <PartLabel id={id} lang={lang} />
    </button>
  );
  const zone = (group: GroupId, title: Text, body: ReactNode) => (
    <section key={group} className="pic-phone-zone" data-zone={group}>
      <h4>
        {title[lang]}
        {GROUPS[group].namespace ? (
          <code>{GROUPS[group].namespace}</code>
        ) : null}
      </h4>
      {body}
    </section>
  );
  const plain = (group: GroupId, title: Text = GROUPS[group].name) => {
    const parts = GROUPS[group].parts.filter((id) => active.has(id));
    return parts.length === 0
      ? null
      : zone(
          group,
          title,
          <div className="pic-phone-grid" data-quiet={!GROUPS[group].namespace}>
            {parts.map((id, index) =>
              button(id, parts.length % 2 === 1 && index === parts.length - 1),
            )}
          </div>,
        );
  };

  const servers = corePlaces(active);
  const upkeep = UPKEEP.filter((id) => active.has(id));
  const core =
    servers.length + upkeep.length === 0
      ? null
      : zone(
          "core",
          GROUPS.core.name,
          <>
            {servers.length > 0 ? (
              <div className="pic-phone-grid">
                {servers.map(({ id, column, row, span }) =>
                  button(id, column === "1 / -1", {
                    gridColumn: column,
                    gridRow: `${row} / span ${span}`,
                  }),
                )}
              </div>
            ) : null}
            {upkeep.length > 0 ? (
              <div className="pic-phone-grid" data-upkeep>
                {upkeep.map((id) => button(id, upkeep.length === 1))}
              </div>
            ) : null}
          </>,
        );

  // The stores stand on top where most lines run up to them.
  const storesFirst =
    !active.has("slack-user") &&
    !active.has("web") &&
    (["storage", "routine", "network"].includes(viewId) ||
      !(active.has("runtime") || active.has("scheduler")));

  return (
    <section className="pic-phone" aria-label={WORDS.mapTitle[lang]}>
      <h3>
        {WORDS.mapTitle[lang]}{" "}
        <small>· {(picked?.title ?? WORDS.mainWires)[lang]}</small>
      </h3>
      <div
        className="pic-phone-map"
        data-main={picked ? undefined : viewId}
        ref={map}
      >
        {plain("people")}
        {storesFirst ? plain("stores") : null}
        {core}
        {plain("workers")}
        {plain("docker")}
        {storesFirst ? null : plain("stores")}
        {plain(
          "external",
          active.has("proxy") ? WORDS.throughProxy : GROUPS.external.name,
        )}
        {plain("options")}
        {drawing ? (
          <Wires
            name={name}
            viewBox={`0 0 ${drawing.width} ${drawing.height}`}
            paths={drawing.paths}
          />
        ) : null}
      </div>
      {kinds.length > 0 ? (
        <div className="pic-phone-key">
          <WireKey kinds={kinds} lang={lang} />
        </div>
      ) : null}
      <small className="pic-phone-hint">{WORDS.phoneHint[lang]}</small>
    </section>
  );
}

/** Two columns: Slack and the API above, then the proxy beside what uses it. */
function corePlaces(active: Set<PartId>) {
  const places: { id: PartId; column: string; row: number; span: number }[] =
    [];
  let row = 1;
  function pair(...ids: PartId[]) {
    const here = ids.filter((id) => active.has(id));
    here.forEach((id, index) => {
      places.push({
        id,
        column: here.length === 1 ? "1 / -1" : `${index + 1}`,
        row,
        span: 1,
      });
    });
    if (here.length > 0) row += 1;
  }
  pair("slack", "api");
  if (["runtime", "scheduler", "proxy"].every((id) => active.has(id as PartId)))
    places.push(
      { id: "runtime", column: "1", row, span: 1 },
      { id: "scheduler", column: "1", row: row + 1, span: 1 },
      { id: "proxy", column: "2", row, span: 2 },
    );
  else pair("runtime", "scheduler", "proxy");
  return places;
}
