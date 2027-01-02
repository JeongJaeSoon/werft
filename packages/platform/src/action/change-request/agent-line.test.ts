import { describe, expect, test } from "bun:test";
import {
  actor,
  HEAD,
  LINKED,
  type PullRequestWorld,
  pullRequestWorld,
  SESSION,
} from "../../testing/pull-request-world.ts";
import {
  agentLine,
  createAgentLineOf,
  renamedAgentLine,
  withoutAgentLine,
} from "./agent-line.ts";

const DEV = {
  name: "Dev helper",
  character: { kind: "gull", color: "red" },
} as const;
const URL_OF = `https://console.example.com/sessions/${SESSION}`;
const LINE = `<img src="https://jeongjaesoon.github.io/werft/agent-face/gull-red.svg" width="24" height="24" alt="" align="top"> **Dev helper** · [View session](<${URL_OF}>)`;

const line = (name: string) =>
  agentLine({ agent: { ...DEV, name }, sessionUrl: null, face: false });

describe("the line an agent's text opens with", () => {
  test("is its face at a fixed size, its name and its session", () => {
    expect(agentLine({ agent: DEV, sessionUrl: URL_OF, face: true })).toBe(
      LINE,
    );
  });

  test("keeps a name one plain line of text, and notifies no one by it", () => {
    expect(line("**Boss** <b>x</b>\n# [a](b)")).toBe(
      "**\\*\\*Boss\\*\\* \\<b\\>x\\<\\/b\\> \\# \\[a\\]\\(b\\)**",
    );
    expect(line("@octocat")).toBe("**\\@​octocat**");
    expect(line("개발 도우미")).toBe("**개발 도우미**");
  });

  test("has no face on an Enterprise Server or for an unknown repository, and is empty without an agent", async () => {
    let agent: typeof LINKED.agent = DEV;
    const lineOf = createAgentLineOf({
      attribution: { attribution: async () => ({ ...LINKED, agent }) },
      catalog: {
        connections: {},
        repositories: {
          app: { url: "https://github.com/acme/app", branch: "main" },
          ghes: { url: "https://git.example.com/acme/app", branch: "main" },
        },
      } as never,
      consoleOrigin: null,
    });
    const at = (repositoryId: string) =>
      lineOf({ sessionId: SESSION, repositoryId });
    expect(await at("app")).toStartWith("<img ");
    expect(await at("ghes")).toBe("**Dev helper**");
    expect(await at("gone")).toBe("**Dev helper**");
    agent = null;
    expect(await at("app")).toBe("");
  });

  test("is told from text: only a line of its shape at the top comes off", () => {
    expect(withoutAgentLine(`\n${LINE}\r\n\r\n${LINE}\n\nText`)).toBe("Text");
    for (const text of [
      "**Note** read this",
      "**Summary**\n\nText",
      `Text\n${LINE}`,
      "",
    ]) {
      expect(withoutAgentLine(text)).toBe(text);
    }
    expect(renamedAgentLine("**B**", `${LINE}\n\nText`)).toBe("**B**\n\nText");
    expect(renamedAgentLine("**B**", "Text")).toBe("Text");
    // The line endings under it stay as they are.
    expect(renamedAgentLine("**B**", `${LINE}\r\n\r\nOne\r\nTwo`)).toBe(
      "**B**\n\nOne\r\nTwo",
    );
  });
});

describe("every text the App writes on a pull request opens with it", () => {
  const MINE = LINE.replace("Dev helper", "Boss");
  const write: Record<
    string,
    (world: PullRequestWorld, text: string) => Promise<string | undefined>
  > = {
    "a pull request opened with fields": async (world, text) => {
      await world.service.open(actor, SESSION, {
        readBody: async () => ({ head: HEAD, summary: text }),
      });
      return [...world.pulls.values()][0]?.body;
    },
    "a pull request opened with a body": async (world, text) => {
      await world.service.open(actor, SESSION, {
        readBody: async () => ({ head: HEAD, body: text }),
      });
      return [...world.pulls.values()][0]?.body;
    },
    "a body written again": async (world, text) => {
      world.opened();
      await world.service.update(actor, SESSION, 7, {
        readBody: async () => ({ body: text }),
      });
      return world.pulls.get(7)?.body;
    },
    "a comment": async (world, text) => {
      world.opened();
      await world.service.comment(actor, SESSION, 7, {
        readBody: async () => ({ body: text }),
      });
      return world.comments.at(-1)?.body;
    },
    "an edited comment": async (world, text) => {
      world.opened();
      await world.service.comment(actor, SESSION, 7, {
        readBody: async () => ({ body: text, marker: "status" }),
      });
      return world.comments.at(-1)?.body;
    },
    "an answer to a line comment": async (world, text) => {
      world.opened();
      await world.service.comment(actor, SESSION, 7, {
        readBody: async () => ({ body: text, in_reply_to: 31 }),
      });
      return world.comments.at(-1)?.body;
    },
  };
  for (const [name, written] of Object.entries(write)) {
    test(`${name}, over a line the agent wrote itself`, async () => {
      const world = () =>
        pullRequestWorld({ attribution: { ...LINKED, agent: DEV } });
      const plain = await written(world(), "Done");
      expect(plain).toStartWith(`${LINE}\n\n`);
      expect(await written(world(), `${MINE}\n\nDone`)).toBe(plain);
    });
  }

  test("an adopted pull request takes this agent's, and one a person wrote stays theirs", async () => {
    const adopt = async (body: string) => {
      const world = pullRequestWorld({
        attribution: { ...LINKED, agent: DEV },
      });
      world.add({ number: 3, body });
      await world.service.open(actor, SESSION, {
        readBody: async () => ({ head: HEAD }),
      });
      return world.pulls.get(3)?.body;
    };
    expect(await adopt(`${MINE}\n\nText`)).toStartWith(`${LINE}\n\nText\n`);
    expect(await adopt("Text")).toStartWith("Text\n");
  });

  test("the longest text still fits GitHub with it", async () => {
    const long = "x".repeat(70_000);
    for (const written of Object.values(write)) {
      const world = pullRequestWorld({
        attribution: { ...LINKED, agent: DEV },
      });
      expect((await written(world, long))?.length).toBeLessThanOrEqual(65_536);
    }
  });
});
