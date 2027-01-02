import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ApiDocument,
  apiChanges,
  report,
} from "../.github/scripts/api-changes.ts";

// biome-ignore lint/suspicious/noExplicitAny: the document is edited in place
type Loose = any;

const text = readFileSync(
  join(import.meta.dir, "../docs/openapi.json"),
  "utf8",
);
const document = (): ApiDocument => JSON.parse(text);

/** The changes between the API's document and the same one after `edit`. */
function after(edit: (document: Loose) => void) {
  const changed = document();
  edit(changed);
  return apiChanges(document(), changed);
}
const schema = (document: Loose, name: string) =>
  document.components.schemas[name];

describe("what a pull request changes in the API", () => {
  test("nothing: the run says so", () => {
    const changes = after(() => {});
    expect(changes).toEqual([]);
    expect(report(changes).annotation).toBe(
      "::notice title=API changes::No API changes",
    );
    expect(report(changes).summary).toContain("No API changes.");
  });

  test("an added API breaks no caller", () => {
    const changes = after(({ paths }) => {
      paths["/v1/new"] = { get: paths["/v1/teams"].get };
    });
    expect(changes).toEqual([
      { api: "GET /v1/new", kind: "added", breaking: [] },
    ]);
    expect(report(changes).annotation).toBe(
      "::notice title=API changes%2C none breaking::1 added, 0 changed, 0 removed%0Aadded GET /v1/new",
    );
  });

  test("a removed API breaks its callers, and the title says it", () => {
    const changes = after(({ paths }) => {
      delete paths["/v1/teams"].post;
    });
    expect(changes).toEqual([
      { api: "POST /v1/teams", kind: "removed", breaking: ["no longer there"] },
    ]);
    const { annotation, summary } = report(changes);
    expect(annotation).toStartWith("::warning title=1 breaking API change::");
    expect(summary).toStartWith("### 1 breaking API change\n");
    expect(summary).toContain(
      "| removed | `POST /v1/teams` | no longer there |",
    );
  });

  const breaking = (edit: (document: Loose) => void) =>
    after(edit).find((change) => change.api === "POST /v1/teams")?.breaking;

  test.each<[string, (document: Loose) => void, RegExp]>([
    [
      "a field the body newly requires",
      (d) => {
        const body = schema(d, "CreateTeamRequest");
        body.properties.color = { type: "string" };
        body.required.push("color");
      },
      /^body: the receiver requires "color"/,
    ],
    [
      "a narrower body field",
      (d) => {
        schema(d, "CreateTeamRequest").properties.name = { type: "integer" };
      },
      /^body\.name: /,
    ],
    [
      "an answer field that is gone",
      (d) => {
        const answer = schema(d, "TeamChangeResponse");
        const [name] = answer.required;
        delete answer.properties[name];
        answer.required = answer.required.filter((n: string) => n !== name);
      },
      /^answer: the receiver requires /,
    ],
    [
      "another success status",
      (d) => {
        const { responses } = d.paths["/v1/teams"].post;
        responses["200"] = responses["201"];
        delete responses["201"];
      },
      /^answer: 201 is no longer given$/,
    ],
    [
      "a new required parameter",
      (d) => {
        d.paths["/v1/teams"].post.parameters.push({
          in: "query",
          name: "dry_run",
          required: true,
          schema: {},
        });
      },
      /^query dry_run: new and required$/,
    ],
    [
      "another scope",
      (d) => {
        d.paths["/v1/teams"].post.security = [];
      },
      /^credentials: /,
    ],
  ])("%s breaks a caller", (_, edit, line) => {
    expect(breaking(edit)?.[0]).toMatch(line);
  });

  test.each<[string, (document: Loose) => void]>([
    [
      "an optional body field",
      (d) => {
        schema(d, "CreateTeamRequest").properties.color = { type: "string" };
      },
    ],
    [
      "one more answer field",
      (d) => {
        const answer = schema(d, "TeamChangeResponse");
        answer.properties.color = { type: "string" };
        answer.required.push("color");
      },
    ],
    [
      "another description",
      (d) => {
        d.paths["/v1/teams"].post.description = "Other words.";
      },
    ],
  ])("%s is a change that breaks none", (_, edit) => {
    expect(breaking(edit)).toEqual([]);
  });
});
