"use client";

import { type ReactNode, useId, useState } from "react";
import { type AccessCase, PLACES, type Place } from "@/lib/access-by-place";
import { ACCESS_WORDS } from "@/lib/access-words";
import type { Locale } from "@/lib/i18n";

/** What an agent uses in the place picked. Without scripts the table stands alone. */
export function AccessPicker({ lang }: { lang: Locale }) {
  const words = ACCESS_WORDS[lang];
  const [place, setPlace] = useState<Place>("mine");
  const [picked, setPicked] = useState<string>("inside");
  const cases: Record<string, AccessCase> = PLACES[place];
  const names: Record<string, string> = words.places[place].cases;
  const answer = cases[picked];
  if (answer === undefined) return null;
  return (
    <div className="not-prose my-6 flex flex-col gap-4 noscript:hidden">
      <Choices
        legend={words.picker.place}
        options={Object.entries(words.places).map(([id, { name }]) => [
          id,
          name,
        ])}
        value={place}
        onPick={(id) => {
          setPlace(id as Place);
          setPicked(Object.keys(PLACES[id as Place])[0] ?? "");
        }}
      />
      <Choices
        legend={words.picker.when}
        options={Object.entries(names)}
        value={picked}
        onPick={setPicked}
      />
      <div aria-live="polite" className="grid gap-3 md:grid-cols-3">
        <Panel title={words.picker.connections}>
          {answer.connections.length === 0 ? (
            <p>{words.none}</p>
          ) : (
            <ol className="list-decimal space-y-1 ps-5">
              {answer.connections.map((one) => (
                <li key={one}>{words.connections[one]}</li>
              ))}
            </ol>
          )}
          {answer.connections.length > 1 ? (
            <p className="text-fd-muted-foreground">{words.picker.inOrder}</p>
          ) : null}
        </Panel>
        <Panel title={words.picker.memory}>
          <Facts
            facts={[
              [
                words.picker.reads,
                answer.reads
                  .map((one) => words.folders[one])
                  .join(words.comma) || words.none,
              ],
              [
                words.picker.writes,
                answer.writes === null
                  ? words.none
                  : words.folders[answer.writes],
              ],
            ]}
          />
        </Panel>
        <Panel title={words.picker.answer}>
          <Facts
            facts={[
              [words.picker.goesTo, words.answers[answer.answers]],
              [words.picker.readers, words.readers[answer.readers]],
            ]}
          />
        </Panel>
      </div>
    </div>
  );
}

function Choices({
  legend,
  options,
  value,
  onPick,
}: {
  legend: string;
  options: [id: string, name: string][];
  value: string;
  onPick(id: string): void;
}) {
  const group = useId();
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {options.map(([id, name]) => (
          <label
            key={id}
            className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border bg-fd-card px-3 py-2 text-sm hover:bg-fd-accent has-checked:border-fd-primary"
          >
            <input
              type="radio"
              name={group}
              checked={id === value}
              onChange={() => onPick(id)}
              className="shrink-0 accent-fd-primary"
            />
            {name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 rounded-lg border bg-fd-card p-4 text-sm">
      <h3 className="font-medium">{title}</h3>
      {children}
    </section>
  );
}

function Facts({ facts }: { facts: [term: string, detail: string][] }) {
  return (
    <dl className="space-y-2">
      {facts.map(([term, detail]) => (
        <div key={term}>
          <dt className="text-fd-muted-foreground">{term}</dt>
          <dd>{detail}</dd>
        </div>
      ))}
    </dl>
  );
}
