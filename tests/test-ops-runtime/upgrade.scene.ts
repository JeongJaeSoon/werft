import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { Api, bash, e2eEnv, e2eStack, scripted, write } from "../e2e/client.ts";
import { type Channel, chatIn, setUpChannel } from "./chat.ts";

/**
 * One point of the upgrade upgrade.sh takes an installation through, named by
 * UPGRADE_STAGE; what it learned for the next is kept in UPGRADE_STATE.
 *
 *   saved     on the release: four sessions are checkpointed, of an agent with
 *             GitHub on and of one with it off, and one holds an output file.
 *             One just rests, the others are paused
 *   first     the new control host is up and nobody waited: the resting
 *             session goes on with its next message
 *   upgraded  the whole target is up: the output file downloads, its session
 *             goes on and still has it, and a mention and a new session are
 *             answered
 *   back      the release again: the sessions the target never ran go on,
 *             the output file still downloads, and a mention is answered
 */
const stages = ["saved", "first", "upgraded", "back"] as const;
const stage = stages.find((one) => one === process.env.UPGRADE_STAGE);
const statePath = process.env.UPGRADE_STATE;
const slackUrl = process.env.E2E_SLACK_URL;
if (!stage || !statePath || !slackUrl)
  throw new Error(
    "UPGRADE_STAGE, UPGRADE_STATE and E2E_SLACK_URL are set by tests/test-ops-runtime/upgrade.sh",
  );

/** A session with the script ids of its turns, oldest first. */
type Kept = { id: string; scripts: string[] };
type State = {
  channel: Channel;
  sessions: Record<"report" | "resting", Kept> & {
    /** One of each agent: the target never runs them. */
    untouched: Kept[];
  };
};
const FILE = "out/report.md";
const TEXT = "written before the upgrade";
const TIMEOUT = 420_000;

if (stage === "saved") {
  const { accept_url: link } = JSON.parse(
    readFileSync(process.env.UPGRADE_SETUP_LINK ?? "", "utf8"),
  ) as { accept_url: string };
  process.env.E2E_SETUP_TOKEN = link.replace(/^.*#setup=/, "");
  // Its connection is what the agents of e2eStack run on.
  const channel = await setUpChannel(e2eEnv().apiUrl, slackUrl);
  writeFileSync(statePath, JSON.stringify({ channel }));
}
const state = JSON.parse(readFileSync(statePath, "utf8")) as State;
const env = await e2eStack({ recover: false });
const api = new Api(env);
const { mention, answered } = chatIn(slackUrl, () => state.channel);
/** By whether GitHub is on. */
const agents = { on: env.agentId, off: env.noRepositoryAgentId };

/** As the agent's GitHub tab saves it, for no repository yet. */
async function setGitHub() {
  const put = async (agent: string | undefined, what: string, body: object) => {
    const response = await fetch(
      `${env.apiUrl}/v1/agents/${agent}/github/${what}`,
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          cookie: env.approveCookie ?? "",
          "x-requested-with": "werft-web",
        },
        body: JSON.stringify(body),
      },
    );
    return response.status;
  };
  const save = (features: object) =>
    put(agents.on, "settings", {
      expected_revision: null,
      settings: { repositories: [], actions_allow: [], features },
    });
  expect(await put(agents.off, "enabled", { enabled: false })).toBe(200);
  expect(await put(agents.on, "enabled", { enabled: true })).toBe(200);
  const off = {
    workflows: false,
    actions: false,
    checks: false,
    review: false,
  };
  const saved = await save(off);
  // v0.10.0 wants `issues` too, which later releases refuse.
  expect(saved === 400 ? await save({ ...off, issues: false }) : saved).toBe(
    200,
  );
}

async function completed(id: string, turnId: string) {
  expect((await api.settleAllowing(id, turnId)).status).toBe("completed");
  await api.sessionUntil(
    id,
    `checkpoints turn ${turnId}`,
    (s) => s.durability.last_checkpointed_turn_id === turnId,
  );
}

/** A new session whose first turn is done and checkpointed. */
async function newSession(
  name: string,
  github: keyof typeof agents,
  steps: ReturnType<typeof bash>[] = [],
) {
  const script = `upgrade-${name}-1`;
  const created = await api.createSession(
    scripted(script, steps, "done"),
    undefined,
    null,
    { agent_id: agents[github] },
  );
  expect(created.status).toBe(201);
  const id = created.body.session_id;
  await completed(id, "1");
  return { id, scripts: [script] };
}

async function control(id: string, operation: "pause" | "resume", to: string) {
  const sent = await api.control(id, operation, {
    expected_revision: (await api.session(id)).revision,
    ...(operation === "pause" ? { reason: "upgrade rehearsal" } : {}),
  });
  expect(sent.status).toBe(202);
  await api.sessionUntil(id, `is ${to}`, (s) => s.admission_state === to);
}

/** The next turn completes, and the model is sent the ones before it. */
async function goesOn(
  session: Kept,
  name: string,
  steps: ReturnType<typeof bash>[] = [],
) {
  const script = `upgrade-${name}-${session.scripts.length + 1}`;
  const { turn_id: turn } = await api.send(
    session.id,
    scripted(script, steps, "done"),
  );
  await completed(session.id, turn);
  const [call] = await api.modelCalls(script);
  for (const earlier of session.scripts)
    expect(call?.history).toContain(earlier);
  session.scripts.push(script);
  return turn;
}

/** `goesOn`, and the file its first turn wrote is in the workspace. */
async function goesOnWithFile(session: Kept, name: string) {
  const turn = await goesOn(session, name, [
    bash(`grep -qx '${TEXT}' /workspace/${FILE} && echo still-there`),
  ]);
  const results = await api.events(
    session.id,
    ({ event, data }) => event === "tool_result" && data.turn_id === turn,
  );
  expect(JSON.stringify(results)).toContain("still-there");
}

async function expectReport(id: string) {
  const { items } = await api.expect<{ items: { path: string }[] }>(
    200,
    "GET",
    `/v1/sessions/${id}/outputs`,
  );
  expect(items.map(({ path }) => path)).toContain(FILE);
  const file = await fetch(
    `${env.apiUrl}/v1/sessions/${id}/outputs/${encodeURIComponent(FILE)}`,
    { headers: { authorization: `Bearer ${env.apiKey}` } },
  );
  expect({ status: file.status, text: await file.text() }).toEqual({
    status: 200,
    text: TEXT,
  });
}

async function expectAnswered(id: string) {
  await answered(id, await mention(id));
}

if (stage === "saved")
  test(
    "sessions are saved on the release, one with an output file",
    async () => {
      await setGitHub();
      const report = await newSession("report", "on", [
        write(`/workspace/${FILE}`, TEXT),
      ]);
      await expectReport(report.id);
      const untouched = [
        await newSession("untouched-on", "on", [
          write(`/workspace/${FILE}`, TEXT),
        ]),
        await newSession("untouched-off", "off"),
      ];
      for (const { id } of [report, ...untouched])
        await control(id, "pause", "paused");
      const resting = await newSession("resting", "off");
      await expectAnswered("before");
      state.sessions = { report, resting, untouched };
    },
    TIMEOUT,
  );

if (stage === "first")
  test(
    "the first message after the control host's upgrade goes on",
    async () => {
      await goesOn(state.sessions.resting, "resting");
    },
    TIMEOUT,
  );

if (stage === "upgraded") {
  test(
    "a session saved before the upgrade goes on with its file",
    async () => {
      const { report } = state.sessions;
      await expectReport(report.id);
      await control(report.id, "resume", "active");
      await goesOnWithFile(report, "report");
      await expectReport(report.id);
    },
    TIMEOUT,
  );
  test(
    "a new session and a mention are answered",
    async () => {
      await newSession("new", "on");
      await expectAnswered("upgraded");
    },
    TIMEOUT,
  );
}

if (stage === "back")
  test(
    "after the rollback the saved sessions go on, and the file and a mention are there",
    async () => {
      const { report, untouched } = state.sessions;
      const [on, off] = untouched;
      if (!on || !off) throw new Error("two sessions were left untouched");
      for (const { id } of untouched) await control(id, "resume", "active");
      await goesOnWithFile(on, "untouched-on");
      await goesOn(off, "untouched-off");
      await expectReport(report.id);
      await expectAnswered("back");
    },
    TIMEOUT,
  );

test("what the next stage needs is kept", () => {
  expect(state.sessions).toBeDefined();
  writeFileSync(statePath, JSON.stringify(state));
});
