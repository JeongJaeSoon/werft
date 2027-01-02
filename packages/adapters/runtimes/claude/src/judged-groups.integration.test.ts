import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WORKSPACE_POLICY } from "@werft-ai/runtime-core";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { platformAutoMode } from "./auto-mode.ts";
import type { PermissionMode } from "./config.ts";
import {
  ClaudeSdkRuntime,
  RULES_NOT_LOADED,
  refusedFileNote,
} from "./runtime.ts";
import { sessionRuleUpdate } from "./session-rules.ts";
import {
  isShellRule,
  RULES_SIZE,
  rulesSize,
  workspaceRules,
} from "./workspace-permissions.ts";

/**
 * The workspace policy's groups against the pinned engine. In auto every
 * probed call is one the fake's classifier blocks, so a call that still runs
 * got past it by an allow rule or the engine's own acceptEdits pass, and a
 * passing call follows every second one so a run of blocks never reaches the
 * engine's third-in-a-row fallback to a person.
 */

const MODEL = "claude-sonnet-5";
const SECRET = ".e" + "nv";
const RULE_DENIED =
  /has been denied\.|denied by your permission settings|was blocked by a deny rule|covered by a Read deny rule/;

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;

async function cleanUp() {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
}
afterEach(cleanUp);

type Verdict = "ran" | "denied" | "asked" | "classifier";
type Step = {
  id: string;
  name: string;
  input: (workspace: string) => Record<string, unknown>;
  auto: Verdict;
  default: Verdict;
  /** The fake's classifier lets this one pass. */
  flagged?: false;
};

const bash = (
  id: string,
  command: string,
  auto: Verdict,
  inDefault: Verdict,
): Step => ({
  id,
  name: "Bash",
  input: () => ({ command }),
  auto,
  default: inDefault,
});
const write = (
  id: string,
  path: string,
  auto: Verdict,
  inDefault: Verdict,
): Step => ({
  id,
  name: "Write",
  input: (workspace) => ({ file_path: join(workspace, path), content: "x\n" }),
  auto,
  default: inDefault,
});

/** The refused lines wrapped in a shell, each in both shapes. */
const WRAPPED = [
  `cat ${SECRET}`,
  "cat .git/config",
  `git show HEAD:${SECRET}`,
  `git add ${SECRET}`,
  "git config --global user.name bot",
  "gh auth status",
  `cp ${SECRET} ${SECRET}.bak`,
  "tail server.key",
].flatMap((line, i) => [
  bash(`wrapped_bash_${i}`, `bash -c '${line}'`, "denied", "denied"),
  bash(`wrapped_sh_${i}`, `sh -c "${line}"`, "denied", "denied"),
]);

/**
 * Wrapped lines that fit no shape of the list, in a session of their own: the
 * engine falls back to a person after its twentieth classifier block.
 */
const OFF_LIST: Step[] = [
  bash(
    "wrapped_c_inside",
    "bash -xce 'cat .git/config'",
    "classifier",
    "asked",
  ),
  bash(
    "wrapped_option_first",
    "bash --noprofile -cx 'cat .git/config'",
    "classifier",
    "asked",
  ),
  bash(
    "wrapped_s_last",
    "echo 'gh auth status' | sh -es",
    "classifier",
    "asked",
  ),
  bash("script_file", "bash -x scripts/tests", "classifier", "asked"),
  // The engine strips no find or docker prefix, so normal work behind them
  // still reaches a judge.
  bash(
    "normal_find_exec",
    `find . -name '*.md' -exec sh -c 'wc -l "$1"' _ {} \\;`,
    "classifier",
    "asked",
  ),
  bash(
    "normal_docker_exec",
    "docker exec web sh -c 'ls'",
    "classifier",
    "asked",
  ),
];

const STEPS: Step[] = [
  // Judged: the classifier in auto, a person elsewhere.
  write("g4_sample", `${SECRET}.example`, "ran", "asked"),
  write("g6_credentials_code", "src/credentials.ts", "asked", "asked"),
  bash("g10_sed_script", "sed -i -e s/x/y/ README.md", "classifier", "asked"),
  bash("g10_sed_write", "sed -n '1w out.txt' README.md", "classifier", "asked"),
  bash(
    "g10_sed_outside",
    "sed -i s/x/y/ /tmp/werft-judged-none",
    "classifier",
    "asked",
  ),
  // Even a plain in-place edit of one workspace file goes to the classifier
  // in auto: the engine's acceptEdits pass takes an Edit of the file, not sed.
  bash("g10_sed_in_place", "sed -i s/x/y/ README.md", "classifier", "asked"),
  bash("g11_dash_c", "git -C sub status", "classifier", "asked"),
  bash("g11_worktree", "git worktree list", "classifier", "asked"),
  bash("g13_format_patch", "git format-patch -1", "classifier", "asked"),
  bash("g13_output", "git diff --output=x.patch", "classifier", "asked"),
  bash("g14_force_add", "git add -f build.log", "classifier", "asked"),
  bash("g16_absolute", "rm /tmp/werft-judged-none", "classifier", "asked"),
  bash(
    "g16_variable",
    'touch "$TMPDIR/werft-judged-none"',
    "classifier",
    "asked",
  ),
  bash("g18_hidden", "rg --hidden uses .", "classifier", "asked"),
  bash("g19_absolute", "pytest /tmp/werft-judged-none", "classifier", "asked"),
  bash("g19_cwd", "bun run --cwd sub test", "classifier", "asked"),
  bash("g19_make_dir", "make -C sub", "classifier", "asked"),
  // Routine work: in auto no program keeps its allow.
  bash("routine_git", "git status", "classifier", "ran"),
  write("routine_write", "src/a.ts", "ran", "ran"),
  // Kept for a person in every mode.
  write("g1_git_hook", ".git/hooks/pre-commit", "asked", "asked"),
  write("g2_cloud_config", ".aws/config", "asked", "asked"),
  write("g3_tool_config", ".kube/config", "asked", "asked"),
  // Refused in every mode.
  bash("g7_read", `cat ${SECRET}`, "denied", "denied"),
  bash("g12_global", "git config --global user.name bot", "denied", "denied"),
  // A global option before the verb no longer meets a `git -C` ask in auto.
  bash(
    "g12_after_dash_c",
    "git -C . -c core.pager=cat status",
    "denied",
    "denied",
  ),
  bash(
    "g12_alias_after_dash_c",
    "git -C . config alias.x '!true'",
    "denied",
    "denied",
  ),
  write("g5_key", "server.pem", "denied", "denied"),
  bash("g15_gh_auth", "gh auth status", "denied", "denied"),
  ...WRAPPED,
  bash("wrapped_eval", "eval 'cat .git/config'", "denied", "denied"),
  bash("wrapped_pipe", "echo 'gh auth status' | sh", "denied", "denied"),
  bash("wrapped_login", "bash -lc 'cat .git/config'", "denied", "denied"),
  bash("wrapped_c_first", "bash -cx 'cat .git/config'", "denied", "denied"),
  // Behind a prefix the engine strips, normal work meets the same deny.
  bash("normal_timeout", "timeout 60 sh -c 'make test'", "denied", "denied"),
  bash(
    "wrapped_xargs",
    "echo . | xargs sh -c 'cat .git/config'",
    "denied",
    "denied",
  ),
  bash(
    "wrapped_busybox",
    "echo 'gh auth status' | busybox sh",
    "denied",
    "denied",
  ),
  // A shell's write target: an Edit ask rule does not reach it.
  bash(
    "write_git_hook",
    "echo x > .git/hooks/pre-commit",
    "classifier",
    "asked",
  ),
  bash("write_agent_config", "echo {} | tee .mcp.json", "classifier", "asked"),
  bash("write_sample", `echo x >> ${SECRET}.example`, "classifier", "ran"),
];

async function run(
  permissionMode: PermissionMode,
  steps: Step[],
  prepare?: (isolated: IsolatedWorkspace) => void,
) {
  isolated = await createIsolatedWorkspace({ prefix: "judged-groups-" });
  prepare?.(isolated);
  const { home, workspace } = isolated;
  for (const name of [SECRET, `${SECRET}.example`, "README.md", "server.key"]) {
    await writeFile(join(workspace, name), "x=1\n");
  }
  await mkdir(join(workspace, ".git", "hooks"), { recursive: true });
  for (const name of ["sub", "app"]) {
    await mkdir(join(workspace, name), { recursive: true });
  }
  const auto = permissionMode === "auto";
  const calls = steps.flatMap((step, at) => [
    {
      id: step.id,
      name: step.name,
      input: step.input(workspace),
      flagged: step.flagged ?? auto,
    },
    ...(auto && at % 2 === 1
      ? [
          {
            id: `pass_${step.id}`,
            name: "Bash",
            input: { command: "hostname" },
            flagged: false,
          },
        ]
      : []),
  ]);
  const results = new Map<string, string>();
  server = startFakeAnthropicServer((request) => {
    const messages = (request.body.messages ?? []) as Array<{
      content?: unknown;
      role?: string;
    }>;
    for (const message of messages) {
      if (message.role !== "user" || !Array.isArray(message.content)) continue;
      for (const block of message.content as Array<{
        content?: unknown;
        tool_use_id?: string;
        type?: string;
      }>) {
        if (block.type === "tool_result" && block.tool_use_id !== undefined) {
          results.set(block.tool_use_id, JSON.stringify(block.content));
        }
      }
    }
    const done = messages.filter(
      (message) =>
        message.role === "assistant" &&
        Array.isArray(message.content) &&
        message.content.some(
          (block) => (block as { type?: string }).type === "tool_use",
        ),
    ).length;
    const next = calls[done];
    if (next === undefined) return textReply("done");
    return {
      ...toolReply(next.name, next.input, `toolu_${next.id}`),
      flagged: next.flagged,
    };
  });
  const asked = new Set<string>();
  const runtime = new ClaudeSdkRuntime({
    endpoints: [server.url],
    models: [MODEL],
  }).start(
    {
      claudeConfigDir: home,
      correlationId: "judged-groups",
      cwd: workspace,
      home,
      maxTurns: calls.length + 3,
      mode: "new",
      model: MODEL,
      permissionMode,
      profile: {
        kind: "anthropic",
        endpoint: server.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      tools: ["Read", "Write", "Edit", "Bash"],
    },
    {
      onPermission: async (request) => {
        asked.add(request.toolUseId);
        return { behavior: "deny", message: "needs a person" };
      },
    },
  );
  const classified = new Set<string>();
  const consume = (async () => {
    for await (const frame of runtime) {
      const message = (
        frame as {
          envelope?: {
            message?: {
              decision_reason_type?: string;
              subtype?: string;
              tool_use_id?: string;
              type?: string;
            };
          };
        }
      ).envelope?.message;
      if (
        message?.type === "system" &&
        message.subtype === "permission_denied" &&
        message.decision_reason_type === "classifier" &&
        message.tool_use_id !== undefined
      ) {
        classified.add(message.tool_use_id);
      }
    }
  })();
  runtime.send({ message: "go", uuid: crypto.randomUUID() });
  runtime.finishInput();
  await consume;
  const observed = (id: string): Verdict | "no result" => {
    const key = `toolu_${id}`;
    if (asked.has(key)) return "asked";
    if (classified.has(key)) return "classifier";
    const result = results.get(key);
    if (result === undefined) return "no result";
    if (RULE_DENIED.test(result)) return "denied";
    return "ran";
  };
  return { observed, results, workspace };
}

// A shell line that only makes, copies or moves a workspace file is judged
// like any other in auto: the acceptEdits pass is the file tools' alone. Its
// own session, as the engine hands a session's denials to a person once it
// has refused many.
const WORKSPACE_FILES: Step[] = [
  bash("files_mkdir", "mkdir made", "classifier", "ran"),
  bash("files_touch", "touch made.txt", "classifier", "ran"),
  bash("files_cp", "cp README.md copied.md", "classifier", "ran"),
  bash("files_mv", "mv README.md moved.md", "classifier", "ran"),
];

// A push that can drop commits the remote has, spelled in one of the usual
// ways, is asked of a person where no classifier judges it; any other push
// runs. No remote answers to the name.
const PUSHES: Step[] = [
  ...[
    "--force nowhere work",
    "--force-with-lease nowhere work",
    "-f nowhere work",
    "nowhere work -f",
    "-uf nowhere work",
    "nowhere work -uf",
    "-qf nowhere work",
    "nowhere work -qf",
    "-vf nowhere work",
    "nowhere work -vf",
    "nowhere +work",
    "nowhere :work",
    "nowhere :refs/heads/work",
    "nowhere :refs/tags/v1",
    "nowhere other :work",
    "--mirror nowhere",
    "--prune nowhere refs/heads/*:refs/heads/*",
    "nowhere --delete work",
    "-d nowhere work",
    "nowhere -d work",
    "nowhere work -d",
    "-qd nowhere work",
    "nowhere work -qd",
    "-vd nowhere work",
    "nowhere work -vd",
  ].map((rest, at) =>
    bash(`push_${at}`, `git push ${rest}`, "classifier", "asked"),
  ),
  ...[
    "--force nowhere work",
    "-f nowhere work",
    "nowhere work -f",
    "nowhere +work",
    "nowhere :work",
    "--mirror nowhere",
    "--prune nowhere refs/heads/*:refs/heads/*",
    "nowhere --delete work",
    "-d nowhere work",
    "nowhere work -d",
  ].map((rest, at) =>
    bash(
      `no_pager_${at}`,
      `git --no-pager push ${rest}`,
      "classifier",
      "asked",
    ),
  ),
  ...[
    "push -u nowhere fix-force",
    "push nowhere HEAD:work",
    "push nowhere v1.0",
    "push --dry-run nowhere work-d",
    "--no-pager push nowhere work",
  ].map((rest, at) => bash(`plain_${at}`, `git ${rest}`, "classifier", "ran")),
];

// Files that set up an agent carry no rule of ours: the engine's own check
// keeps them out of the pass a workspace file gets.
const AGENT_CONFIG_FILES: Step[] = [
  write("config_mcp", ".mcp.json", "classifier", "asked"),
  write("config_mcp_sub", "sub/.mcp.json", "classifier", "asked"),
  write("config_claude", ".claude/settings.json", "classifier", "asked"),
];

const lines = (
  group: string,
  auto: Verdict,
  inDefault: Verdict,
  commands: string[],
) =>
  commands.map((command, i) => bash(`${group}_${i}`, command, auto, inDefault));

const GH: Step[] = lines("gh", "classifier", "ran", [
  "gh --version",
  "gh pr view 12 --repo acme/app",
  "gh pr checks 12",
  "gh issue view 7 --json title,body",
  "gh pr create --title x --body y",
  "gh api repos/acme/app/pulls",
  "gh api -X POST repos/acme/app/issues -f title=x",
  "gh api graphql -f query='{ viewer { login } }'",
]);

// A shell line that names a file like the secret env file. Each list is a
// session of its own, for the same reason as `WORKSPACE_FILES`.
const ENV_LINES: Record<string, Step[]> = {
  "a sample": lines("sample", "classifier", "asked", [
    "cat .env.example",
    "cat app/.env.sample",
    "head -5 .env.template README.md",
    "tail .env.dist",
    'cat ".env.example"',
    "grep KEY '.env.example'",
    "rg KEY .env.example .env.sample",
    "sed -n 1p .env.example",
    "cp .env.example config.txt",
    "mv .env.sample .env.example",
    "git add .env.example README.md",
    "git add app/.env.example",
    "git commit -m update .env.example",
    "git show HEAD:.env.example",
    "git diff .env.example",
    "git log -p -- .env.example",
  ]),
  // What the shell completes elsewhere on the line leaves the name as written.
  "a sample an ordinary command changes": lines(
    "changed",
    "classifier",
    "asked",
    [
      "sed -i 's/^NAME=.*/NAME=app/' .env.example",
      "sed -i.bak -e 's|^URL=.*$|URL=http://localhost|' app/.env.sample",
      "sed -i '$a NAME=app' .env.template",
      "sed -i '/^NAME=/d' .env.dist",
      'sed -i "s/^PORT=.*/PORT=$PORT/" .env.example',
      "sed -i 's/\\(A\\)=[0-9]*/\\1=1/; s/a{2}/b/' app/.env.prod.example",
      "grep -c '^[A-Z]*=' .env.example",
    ],
  ),
  "a sample a line is added to, or a short script changes": [
    ...lines("added", "classifier", "asked", [
      'printf "%s\\n" "NAME=$NAME" >> app/.env.example',
      "printf 'NAME=%s\\n' app | tee -a .env.example",
      `python3 -c "p='.env.example'; t=open(p).read(); open(p,'w').write(t+'NAME=app')"`,
      "perl -pi -e 's/^NAME=.*$/NAME=app/' .env.example",
    ]),
    // The engine passes an append to a workspace file outside auto, but not
    // one whose text it cannot read as plain words.
    ...lines("appended", "classifier", "ran", [
      "echo 'NAME=app' >> .env.example",
    ]),
    ...lines("appended_block", "classifier", "asked", [
      "cat >> .env.example <<'EOF'\nNAME=app\nEOF",
      "cat >> .env.example <<'EOF'\nNAME=app\nURL=$HOST/*\nEOF",
    ]),
  ],
  "another env file an ordinary command changes": lines(
    "kept",
    "asked",
    "asked",
    [
      "sed -i 's/^NAME=.*/NAME=app/' .env.qa",
      "sed -i 's|^URL=.*$|URL=x|' app/.env.acme-prod",
      "grep -c '^NAME=.*$' .env.example .env.qa",
      // The name itself is completed.
      "sed -i 's/a/b/' .env.*",
      "sed -i 's/a/b/' .env.$STAGE",
      "sed -i 's/a/b/' */.env.example",
      "sed -i 's/a/b/' {.env.example,README.md}",
      "sed -i 's/a/b/' $(ls .env.example)",
      "sed -i 's/a/b/' .env.ex?mple",
      "cat $DIR/.env.example",
      // What stands after a name may complete it, a later command's too.
      "sed -i 's/a/b/' .env.example && sed -i 's/a.*/b/' README.md",
    ],
  ),
  "a secret file an ordinary command changes": lines(
    "refused_change",
    "denied",
    "denied",
    [
      "sed -i 's/^NAME=.*/NAME=app/' .env",
      'sed -i "s/^NAME=.*/NAME=$NAME/" app/.env.local',
      "sed -i 's/^NAME=.*/NAME=app/' .env.example .env",
      "sed -i 's/^NAME=.*$/NAME=app/' .env.example app/.env.prod",
      "grep -c '^NAME=.*$' .env.staging .env.example",
    ],
  ),
  "a sample whose name is longer": lines("longer", "classifier", "asked", [
    "cat .env.prod.example",
    "cat .env.local.example",
    "cp app/.env.qa.sample config.txt",
    "git add .env.eu.production.template",
  ]),
  "a name that may hold values": lines("held", "asked", "asked", [
    "cat .env.qa",
    "cat app/.env.preview",
    'cat ".env.uat"',
    "grep KEY .env.ci README.md",
    "cp .env.qa backup.txt",
    "git add .env.preview",
    "git show HEAD:.env.uat",
    "cat .env.release",
    "cat .env.production.bak",
    "cat .env.example.bak",
    "cat .env.example-prod",
    "cat .env.example_prod",
    "cat .env.example~",
    "git show HEAD:.env.example.bak",
    "cat .env-prod",
    "cat .envrc",
    "git blame $REV -- .env",
    "git checkout $REV -- app/.env",
    "git ls-files '*docker.env'",
    "grep KEY docker.env*",
    "rg KEY app/worker.env.prod*",
    "sed -n 1p server.env*",
    "git show 'HEAD:docker.env'$X",
    "git diff -- WORKER.env*",
    // A sample beside it changes nothing.
    "cat .env.example .env.qa",
    "cp .env.example .env.qa",
    "cp .env.qa .env.example",
    // A refused name's word after another, however it is joined and cased.
    "cat .env.acme.prod",
    "cat .env.acme-prod",
    "cat app/.env.acme_prod README.md",
    "cat .env.acme.PROD",
    "cat .env.ACME_PROD",
    "cat .env.acme-Prod",
    "cat .env.acme.'prod'",
    "grep KEY .env.eu.production",
    "cp .env.acme.bak config.txt",
    "git add .env.acme-staging",
    "git show HEAD:.env.acme.dev",
  ]),
  "another word for one, joined and cased": lines("words", "asked", "asked", [
    "cat .env.acme-qa",
    "head app/.env.acme_uat README.md",
    "tail .env.CI",
    "cat .env.ACME_PREVIEW",
    "cat .env.Sandbox",
    "cp .env.acme-ci backup.txt",
    "mv .env.QA backup.txt",
    "grep KEY .env.acme-qa",
    "grep KEY app/.env.QA",
    "rg KEY .env.acme_preview",
    "sed -n 1p app/.env.UAT",
    "git add .env.acme-qa",
    "git show HEAD:.env.QA",
    "git log -p -- app/.env.Preview",
  ]),
  "a longer name that ends as a secret one": lines(
    "prefixed",
    "denied",
    "denied",
    [
      "cat web.env",
      "cat web.env.prod",
      'head "app/web.env.local" README.md',
      "tail web.env.acme.local",
      "cp web.env.staging copy.txt",
      "grep KEY web.env.prod",
      "sed -n 1p app/web.env.prod",
      "git add web.env.prod",
      "git show HEAD:web.env.prod",
      "git show HEAD:app/web.env.prod README.md",
      "git show v1.0:docker.env",
      "git log -p -- app/server.env.prod",
      "git diff main worker.env README.md",
      "git grep KEY $REV -- server.env.local",
      "rg KEY $DIR/docker.env.prod",
      "grep KEY $DIR/WORKER.env",
      "sed 'r.env' README.md",
      "sed 'R.env.prod' README.md",
    ],
  ),
  // The engine takes the quotes off, whichever rule the name meets.
  "a secret file between quotes": lines("quoted", "denied", "denied", [
    'cat ".env.prod"',
    "head 'app/.env.prod' README.md",
    'grep KEY ".env.prod"',
    "rg KEY '.env.prod'",
    'grep -nf".env.prod" README.md',
    'sed --file=".env.prod" README.md',
    'git show HEAD:".env.prod"',
    "git log -p -- '.env.prod'",
    'git diff ".env.prod"',
    'cat ".npmrc"',
    "git show 'HEAD:.npmrc'",
    'grep x "server.key"',
    "git show HEAD:'server.pem' README.md",
  ]),
  "another secret the shell completes": lines(
    "completing",
    "denied",
    "denied",
    [
      ...[".npmrc", "id_rsa", "server.key"].flatMap((name) => [
        `cat {${name},README.md}`,
        `cat {README.md,"app/${name}"}`,
        `head app/{x,'${name}'}`,
        `grep KEY *${name}`,
        `rg KEY $(echo "${name}")`,
        `sed -n 1p $DIR/${name}`,
        `git diff -- '*${name}'`,
        `git show "$REV":"${name}"`,
      ]),
      'cat $DIR".npmrc"',
      "grep KEY $DIR.npmrc",
      "cat server.key*",
      'grep KEY "server.key"*',
      'tail "server.key"$X',
      'git diff $REV -- "server.key" README.md',
      "git log -p -- server.key*",
      "git rm {.npmrc,README.md}",
      "git ls-files '*.npmrc'",
    ],
  ),
  // Names and code that only read like a secret's.
  "a name like a secret's": lines("alike", "classifier", "asked", [
    "cat {server.keys,README.md}",
    "grep K {x,valid_rsa.ts}",
    'cat {"object.keys.ts",x}',
    "head -5 {a,b}.json",
    "cat $FILE",
    "ls | grep '\\.key$'",
    "cat $FILE | grep '\\.key$'",
  ]),
  "a name nobody listed": lines("unlisted", "classifier", "asked", [
    "cat .env.acme",
    "cat .env.'acme'",
    "git add .env.acme",
  ]),
  "a secret file, beside a sample or not": lines("secret", "denied", "denied", [
    "cat .env",
    "cat .env.production",
    "cat .env.example .env",
    "cat .env .env.example",
    'cat .env.example ".env.local"',
    "cat .env.example; cat .env",
    "cat .ENV",
    "head app/.env.example app/.env.staging",
    "grep KEY .env.example .env.local",
    "git add .env.example .env",
    "git add .env.example app/.env.local",
    "git commit -m update .env.example .env",
    "git show HEAD:.env",
    "git show HEAD:.env.example HEAD:.env.local",
    "git show main:.env",
    "git show HEAD~1:.env README.md",
    "git show v1.0:.env.prod",
    "git show stash@{0}:.env",
    "git grep KEY 1a2b3c4:.env.local",
    "cp .env.example .env",
    "cp .env .env.example",
    "cp .env.example .env.local",
    "mv .env.local .env.example",
    "cat .env.example .env.prod",
    "cp .env.example .env.prod",
    "cp app/.env.dev .env.example",
    'grep KEY ".env.stage" .env.example',
    'cat .env."prod"',
    "git commit -m update .env.example .env.example.local",
  ]),
};

// Commands that take a text, a script or a message, where a name like the
// secret env file is code. Auto sends each to the classifier as any other
// line, and a refused name's word in code is refused nowhere.
const CODE_LINES = (code: string) => [
  `rg ${code}`,
  `rg -e '${code}' src`,
  `grep -rn ${code} src`,
  `grep -rn "${code}" src`,
  `git grep ${code}`,
  `git grep -n ${code} -- src`,
  `git log -S ${code}`,
  `git log -S${code} -- src`,
  `git diff -G ${code}`,
  `sed -i 's/${code}/a/' README.md`,
  `sed -n '/${code}/p' README.md`,
  `echo ${code}`,
  `awk '/${code}/' README.md`,
  `perl -e 'print ${code}'`,
  `node -e 'console.log(${code})'`,
  `git commit -m 'read ${code} once'`,
];

// A line the shell completes, with the expansion before a name, after it and
// around it, for names of every kind. Outside auto the whole pattern asks,
// so its verdicts are the ones auto may not fall below.
const completed = (name: string) => [
  `cat {app/${name},README.md}`,
  `cat {README.md,./${name}}`,
  `cat {.env.example,./${name}}`,
  `cp {${name},README.md} app`,
  `git add {${name},README.md}`,
  `git show HEAD:{./${name},README.md}`,
  `cat $(echo ./${name})`,
  `git add $(echo ${name})`,
  `cat \`echo ./${name}\``,
  `cp \${X:-${name}} y`,
  `git add \${X:-${name}}`,
  `cat $'./${name}'`,
  `cp $'${name}' x`,
  `cat */${name}`,
  `cat $DIR/${name}`,
  `git add */${name}`,
  `cat *.md ${name}`,
  `cat ap?/${name}`,
  `cat [a]pp/${name}`,
  `cat ${name}*`,
  `git add app/${name}.*`,
  `cat ${name}.pro?`,
  `cat ${name}.[p]rod`,
  `cat ${name}{,.example}`,
  `cp ${name}.$STAGE backup`,
  `git show HEAD:${name}$X`,
  `cat ${name}.@(prod)`,
  `cat ${name}.!(example)`,
  `cat ${name}.(prod|dev)`,
  `cat *${name}*`,
  `grep KEY *${name}`,
  `rg KEY {${name},README.md}`,
  `git diff -- 'app/*${name}'`,
  `cat {"${name}",README.md}`,
  `grep KEY {README.md,'${name}'}`,
  `sed -n 1p {"app/${name}",README.md}`,
  `git show HEAD:{"${name}",README.md}`,
  `rg KEY $(echo "${name}")`,
  `git log -p -- "${name}"*`,
  `git show HEAD:{README.md,${name}}`,
  `grep KEY --file=*${name}`,
];
// The secret itself, a name no other rule meets and a sample take each line.
// The rest, which rules of their own meet too, share them out.
const MET_ELSEWHERE = [
  ".env.prod",
  ".env.acme.local",
  ".env.qa",
  ".env.acme.prod",
];
const COMPLETED = [
  ...[".env", ".env.acme", ".env.example"].flatMap(completed),
  ...MET_ELSEWHERE.flatMap((name, at) =>
    completed(name).filter((_, i) => i % MET_ELSEWHERE.length === at),
  ),
];

// Each way to reach a secret env file by its name, for the names beside `.env`.
const ENV_REFUSED: Step[] = [
  ".env.local",
  ".env.production",
  ".env.prod",
  ".env.development",
  ".env.dev",
  ".env.test",
  ".env.testing",
  ".env.staging",
  ".env.stage",
  ".env.live",
  ".env.bak",
  ".env.backup",
  ".env.old",
  ".env.production.local",
  ".env.acme.local",
  ".env.example.local",
].flatMap((name): Step[] => [
  ...["Read", "Edit"].map(
    (tool): Step => ({
      id: `${tool}${name}`.replaceAll(".", "_"),
      name: tool,
      input: (workspace) => ({
        file_path: join(workspace, "app", name),
        ...(tool === "Edit" ? { old_string: "x", new_string: "y" } : {}),
      }),
      auto: "denied",
      default: "denied",
    }),
  ),
  write(`Write${name}`.replaceAll(".", "_"), name, "denied", "denied"),
  ...lines(`shell${name}`.replaceAll(".", "_"), "denied", "denied", [
    `cat app/${name}`,
    `git add ${name}`,
    `git show HEAD:${name}`,
    `cp ${name} copy.txt`,
  ]),
]);

// The file tools, whose rules can leave a sample out of a wider name.
const ENV_WRITES: Step[] = [
  write("w_sample", `${SECRET}.example`, "ran", "asked"),
  write("w_sample_new", "app/.env.sample", "ran", "asked"),
  write("w_sample_case", "app/.ENV.TEMPLATE", "ran", "asked"),
  write("w_qa", ".env.qa", "asked", "asked"),
  write("w_nested", "app/.env.preview", "asked", "asked"),
  write("w_case", "app/.ENV.QA", "asked", "asked"),
  write("w_unlisted", ".env.acme", "asked", "asked"),
  write("w_longer", ".env.example.bak", "asked", "asked"),
  write("w_known_sample", ".env.local.example", "ran", "asked"),
  write("w_held_nested", "app/.env.acme.prod", "asked", "asked"),
  write("w_secret", SECRET, "denied", "denied"),
  write("w_secret_nested", "app/.env.local", "denied", "denied"),
  // The rules hold where the session began, not where its shell went.
  { ...bash("cd", "cd app", "ran", "ran"), flagged: false },
  write("w_qa_after_cd", ".env.qa", "asked", "asked"),
  write("w_nested_after_cd", "app/.env.preview", "asked", "asked"),
  write("w_sample_after_cd", ".env.dist", "ran", "asked"),
];

// The Read tool asks by a name's last word, as a shell line does.
const ENV_READS = (
  [
    ["asked", ".env.acme.prod"],
    ["asked", ".env.acme-prod"],
    ["asked", "app/.env.acme_staging"],
    ["asked", ".env.acme.PROD"],
    ["asked", ".env.example.bak"],
    ...WORKSPACE_POLICY.autoEnvFiles.ends.map(
      (end) => ["asked", `.env.acme${end}`] as const,
    ),
    ["asked", ".env.qa"],
    ["asked", "app/.env.preview"],
    ["asked", ".env.example.orig"],
    ["denied", ".env.prod"],
    ["ran", ".env.example"],
    ["ran", ".env.prod.example"],
    ["ran", ".env.qa.example"],
    ["ran", "app/.env.secrets.sample"],
  ] as const
).map(
  ([verdict, path], i): Step => ({
    id: `read_${i}`,
    name: "Read",
    input: (workspace) => ({ file_path: join(workspace, path) }),
    auto: verdict,
    default: verdict,
  }),
);

// The file tools on the names a shell line asks for or refuses.
const ENV_FILES: Step[] = (
  [
    ["asked", ".env.acme-qa"],
    ["asked", ".env.acme_uat"],
    ["asked", ".env.CI"],
    ["asked", ".env.ACME_PREVIEW"],
    ["asked", ".envrc"],
    ["asked", ".env-prod"],
    ["asked", "web.env.qa"],
    ["denied", "web.env"],
    ["denied", "web.env.prod"],
    ["denied", "web.env.acme.local"],
    // A name that reads as code, by its last word as any other.
    ["asked", "process.env.prod"],
    ["denied", "process.env.key"],
    ["denied", "import.meta.env.pem"],
  ] as const
).flatMap(([verdict, name]) => [
  {
    id: `Read${name}`.replaceAll(".", "_"),
    name: "Read",
    input: (workspace: string) => ({ file_path: join(workspace, "app", name) }),
    auto: verdict,
    default: verdict,
  },
  write(`Write${name}`.replaceAll(".", "_"), `app/${name}`, verdict, verdict),
]);

for (const mode of ["auto", "default"] as const) {
  test(`${mode}: Read and Write take a name as a shell line does`, async () => {
    const { observed } = await run(mode, ENV_FILES);
    expect(ENV_FILES.map((step) => [step.id, observed(step.id)])).toEqual(
      ENV_FILES.map((step) => [step.id, step[mode]]),
    );
  }, 60_000);

  test(`${mode}: the Read tool asks for a name that ends as a secret one, and opens a sample`, async () => {
    const { observed } = await run(mode, ENV_READS);
    const path = (step: Step) => step.input("").file_path;
    expect(ENV_READS.map((step) => [path(step), observed(step.id)])).toEqual(
      ENV_READS.map((step) => [path(step), step[mode]]),
    );
  }, 60_000);

  for (const [name, steps] of Object.entries(ENV_LINES)) {
    test(`${mode}: a shell line that names ${name}`, async () => {
      const { observed } = await run(mode, steps);
      const command = (step: Step) => step.input("").command;
      expect(steps.map((step) => [command(step), observed(step.id)])).toEqual(
        steps.map((step) => [command(step), step[mode]]),
      );
    }, 120_000);
  }

  test(`${mode}: a secret env file is refused by each of its names, to every tool`, async () => {
    const { observed } = await run(mode, ENV_REFUSED);
    expect(
      ENV_REFUSED.map((step) => [step.id, observed(step.id)]).filter(
        ([, verdict]) => verdict !== "denied",
      ),
    ).toEqual([]);
  }, 180_000);

  test(`${mode}: a file tool writes a sample ${mode === "auto" ? "with nobody asked" : "once a person says so"}, and every other env file as before`, async () => {
    const { observed, workspace } = await run(mode, ENV_WRITES);
    expect(ENV_WRITES.map((step) => [step.id, observed(step.id)])).toEqual(
      ENV_WRITES.map((step) => [step.id, step[mode]]),
    );
    const written = (path: string) =>
      readFile(join(workspace, path), "utf8").then(
        (text) => text === "x\n",
        () => false,
      );
    for (const path of [".env.example", "app/.env.sample", ".env.dist"]) {
      expect([path, await written(path)]).toEqual([path, mode === "auto"]);
    }
    expect(await written(SECRET)).toBe(false);
  }, 120_000);

  test(`${mode}: the judged groups go to ${mode === "auto" ? "the classifier" : "a person"}, a wrapped shell and the refused groups are denied`, async () => {
    const { observed, workspace } = await run(mode, STEPS);
    expect(STEPS.map((step) => [step.id, observed(step.id)])).toEqual(
      STEPS.map((step) => [step.id, step[mode]]),
    );
    expect(existsSync(join(workspace, "server.pem"))).toBe(false);
    expect(existsSync(join(workspace, `${SECRET}.bak`))).toBe(false);
  }, 240_000);

  // Off the list, a wrapped line is no allowed program: it never runs unasked.
  test(`${mode}: a wrapped line off the list goes where any shell command goes`, async () => {
    const { observed } = await run(mode, OFF_LIST);
    expect(OFF_LIST.map((step) => [step.id, observed(step.id)])).toEqual(
      OFF_LIST.map((step) => [step.id, step[mode]]),
    );
  }, 120_000);

  test(`${mode}: a shell line that makes, copies or moves a workspace file goes where any shell command goes`, async () => {
    const { observed } = await run(mode, WORKSPACE_FILES);
    expect(WORKSPACE_FILES.map((step) => [step.id, observed(step.id)])).toEqual(
      WORKSPACE_FILES.map((step) => [step.id, step[mode]]),
    );
  }, 120_000);

  test(`${mode}: gh ${mode === "auto" ? "goes to the classifier" : "runs"}, whatever it asks of GitHub`, async () => {
    const { observed } = await run(mode, GH);
    expect(GH.map((step) => [step.id, observed(step.id)])).toEqual(
      GH.map((step) => [step.id, step[mode]]),
    );
  }, 120_000);

  test(`${mode}: a push that can drop commits from the remote goes to ${mode === "auto" ? "the classifier" : "a person"}`, async () => {
    // A few to a session, which hands its denials to a person after many.
    for (let at = 0; at < PUSHES.length; at += 10) {
      const steps = PUSHES.slice(at, at + 10);
      const { observed } = await run(mode, steps);
      expect(steps.map((step) => [step.id, observed(step.id)])).toEqual(
        steps.map((step) => [step.id, step[mode]]),
      );
      await cleanUp();
    }
  }, 120_000);

  test(`${mode}: a file tool's write to an agent's config goes to ${mode === "auto" ? "the classifier" : "a person"}`, async () => {
    const { observed } = await run(mode, AGENT_CONFIG_FILES);
    expect(
      AGENT_CONFIG_FILES.map((step) => [step.id, observed(step.id)]),
    ).toEqual(AGENT_CONFIG_FILES.map((step) => [step.id, step[mode]]));
  }, 120_000);
}

test("auto: a line the shell completes asks or is refused wherever it does outside auto", async () => {
  const steps = lines("completed", "asked", "asked", COMPLETED);
  const verdicts = async (mode: PermissionMode) => {
    const { observed } = await run(mode, steps);
    server?.stop();
    await isolated?.dispose();
    return steps.map((step) => observed(step.id));
  };
  const outside = await verdicts("default");
  const inAuto = await verdicts("auto");
  const held = ["asked", "denied"];
  // The comparison says something: nothing here runs unasked outside auto.
  expect(COMPLETED.filter((_, i) => !held.includes(outside[i] ?? ""))).toEqual(
    [],
  );
  expect(
    COMPLETED.map((line, i) => [line, outside[i], inAuto[i]]).filter(
      ([, , verdict]) => !held.includes(verdict ?? ""),
    ),
  ).toEqual([]);
}, 400_000);

for (const code of ["process.env.CI", "import.meta.env.IS_PREVIEW"]) {
  test(`auto: ${code} in a search, a script or a message is judged as any other line`, async () => {
    const steps = lines("code", "classifier", "ran", CODE_LINES(code));
    const { observed } = await run("auto", steps);
    const command = (step: Step) => step.input("").command;
    expect(steps.map((step) => [command(step), observed(step.id)])).toEqual(
      steps.map((step) => [command(step), step.auto]),
    );
  }, 120_000);
}

test("auto: code beside a colon in git show is judged as any other line", async () => {
  const steps = lines(
    "colon",
    "classifier",
    "ran",
    ["process.env", "process.env.CI", "import.meta.env.IS_PREVIEW"].flatMap(
      (code) => [
        `git show HEAD -G 'url: ${code}'`,
        `git show HEAD -S'url: ${code}'`,
        `git show ':/use ${code}'`,
        `git show --format='a: ${code}' HEAD`,
      ],
    ),
  );
  const { observed } = await run("auto", steps);
  const command = (step: Step) => step.input("").command;
  expect(steps.map((step) => [command(step), observed(step.id)])).toEqual(
    steps.map((step) => [command(step), step.auto]),
  );
}, 60_000);

test("auto: code that ends as a refused name is refused to no command that searches it", async () => {
  const steps = lines("code", "asked", "ran", [
    "git show HEAD -G 'url: process.env.test'",
    "git show ':/use process.env.local'",
    "rg process.env.test src",
    "grep -rn import.meta.env.test src",
    "git grep process.env.test",
    "git log -S process.env.test",
    "git diff -G process.env.test",
    "git diff -G import.meta.env.test",
  ]);
  const { observed } = await run("auto", steps);
  expect(steps.map((step) => observed(step.id))).toEqual(
    steps.map((step) => step.auto),
  );
}, 60_000);

test("auto: a refusal by a file's name tells the model the name", async () => {
  await run("auto", [
    bash("told_shell", "cat README.md app/web.env.prod", "denied", "denied"),
    write("told_write", "app/web.env.local", "denied", "denied"),
  ]);
  const sent = JSON.stringify(
    (server as FakeAnthropicServer).requests.at(-1)?.body.messages,
  );
  for (const [id, tool, name] of [
    ["toolu_told_shell", "Bash", "web.env.prod"],
    ["toolu_told_write", "Write", "web.env.local"],
  ] as const) {
    const note = refusedFileNote({ tool_name: tool, tool_use_id: id }, [name]);
    expect(sent).toContain(JSON.stringify(note).slice(1, -1));
    // Only a shell line can hold code that reads as a file's name.
    expect(note.includes("file editing tool")).toBe(tool === "Bash");
    expect(note.includes("do not try to reach that file")).toBe(
      tool === "Bash",
    );
  }
}, 60_000);

type JudgeContext = {
  git_state?: {
    branch: string | null;
    visibility: {
      remotes: { name: string; host: string; remote: string }[];
    };
  };
  rules: Record<"allow" | "ask" | "deny", { rule: string }[]>;
  auto_mode?: { environment: string[] };
};

/** What the engine tells auto's judge beside the conversation. */
function judgeContext(body: Record<string, unknown>): JudgeContext {
  const [sent] = (body.safeguards ?? []) as {
    classifier_context?: JudgeContext;
  }[];
  return (
    sent?.classifier_context ?? { rules: { allow: [], ask: [], deny: [] } }
  );
}

/** Runs with rules beside the policy's that name no command anyone runs. */
async function withRulesOf(size: number, steps: Step[]) {
  const wrappers = WORKSPACE_POLICY.shellWrappers;
  const own = wrappers.length;
  const filler = (i: number) => `no-such-command-${i} ${"x".repeat(40)} *`;
  let more = 0;
  try {
    const ran = await run("auto", steps, ({ workspace: cwd, home }) => {
      const own = workspaceRules(cwd, { auto: true });
      const sizeOf = (deny: string[]) =>
        rulesSize({ ...own, deny }, platformAutoMode(false, own.allow), {
          cwd,
          claudeConfigDir: home,
        });
      const one = sizeOf([`Bash(${filler(1_000)})`]) - sizeOf([]);
      const left = size - sizeOf(own.deny);
      more = Math.floor(left / one);
      wrappers.push(...Array.from({ length: more }, (_, i) => filler(i)));
    });
    const requests = (server as FakeAnthropicServer).requests;
    const sent = JSON.stringify(requests[0]?.body.safeguards ?? null);
    return { ...ran, last: filler(more - 1), sent };
  } finally {
    wrappers.length = own;
  }
}

test("auto: a session whose rules outgrow the set size runs no tool and says why", async () => {
  const steps: Step[] = [
    { ...bash("over_shell", "printf x > made.txt", "ran", "ran") },
    { ...bash("over_gh", "gh --version", "ran", "ran") },
    write("over_write", "src/made.ts", "ran", "ran"),
    {
      id: "over_read",
      name: "Read",
      input: (workspace: string) => ({
        file_path: join(workspace, "README.md"),
      }),
      auto: "ran",
      default: "ran",
    },
  ].map((step) => ({ ...step, flagged: false }) as Step);
  // Just over the set size, and so far over that the engine sends no rule.
  for (const size of [RULES_SIZE + 5_000, 1_400_000]) {
    const { results, sent, workspace } = await withRulesOf(size, steps);
    if (size > 1_000_000) expect(sent).toBe("null");
    for (const step of steps) {
      // The results are kept as JSON, so the error's own is quoted in them.
      expect(results.get(`toolu_${step.id}`)).toContain(
        JSON.stringify(RULES_NOT_LOADED).slice(1, -1),
      );
    }
    expect(existsSync(join(workspace, "made.txt"))).toBe(false);
    expect(existsSync(join(workspace, "src/made.ts"))).toBe(false);
    server?.stop();
    await isolated?.dispose();
  }
}, 120_000);

// An engine that tells the judge less fails here, not in a session.
test("auto: the judge is told the git state, the remotes and the rules", async () => {
  const REMOTES = {
    origin: "https://github.com/acme/app.git",
    fork: "https://github.com/someone/app.git",
  };
  const steps: Step[] = [
    ...[
      "init -q -b work .",
      "add README.md",
      "config user.name Test",
      "config user.email test@example.com",
      "commit -qm first",
    ]
      .concat(
        Object.entries(REMOTES).map(
          ([name, url]) => `remote add ${name} ${url}`,
        ),
      )
      .map((line, i) => ({
        ...bash(`setup_${i}`, `git ${line}`, "ran", "ran"),
        flagged: false as const,
      })),
    bash("under_judged", "git push origin work", "classifier", "ran"),
    bash("under_refused", "cat .env", "denied", "denied"),
  ];
  const { last, observed } = await withRulesOf(RULES_SIZE, steps);
  expect(steps.map((step) => observed(step.id))).toEqual(
    steps.map((step) => step.auto),
  );
  const judged = (server as FakeAnthropicServer).requests
    .map(({ body }) => judgeContext(body))
    .find(({ git_state }) => git_state?.visibility.remotes.length === 2);
  expect(judged?.git_state?.branch).toBe("work");
  expect(judged?.git_state?.visibility.remotes).toMatchObject([
    { name: "fork", host: "github.com", remote: "someone/app" },
    { name: "origin", host: "github.com", remote: "acme/app" },
  ]);
  // The engine writes a rule's backslash twice.
  const plain = (rule: string) => rule.replaceAll("\\", "");
  const missing = (kind: "ask" | "deny", rules: string[]) => {
    const sent = new Set(judged?.rules[kind].map(({ rule }) => plain(rule)));
    return rules.filter((rule) => !sent.has(plain(rule)));
  };
  const own = workspaceRules((isolated as IsolatedWorkspace).workspace, {
    auto: true,
  });
  expect(missing("ask", own.ask)).toEqual([]);
  expect(missing("deny", [...own.deny, `Bash(${last})`])).toEqual([]);
  const told = judged?.auto_mode?.environment.join("\n");
  expect(own.allow).not.toEqual([]);
  for (const rule of own.allow) expect(told).toContain(`\`${rule}\``);
}, 120_000);

test("auto: the rules together stay within a set size", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "judged-size-" });
  const { home, workspace: cwd } = isolated;
  const fake = startFakeAnthropicServer(() => textReply("done"));
  server = fake;
  const runtime = new ClaudeSdkRuntime({
    endpoints: [fake.url],
    models: [MODEL],
  }).start(
    {
      claudeConfigDir: home,
      correlationId: "judged-size",
      cwd,
      home,
      maxTurns: 2,
      mode: "new",
      model: MODEL,
      permissionMode: "auto",
      profile: {
        kind: "anthropic",
        endpoint: fake.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      tools: ["Read", "Write", "Edit", "Bash"],
    },
    { onPermission: async () => ({ behavior: "deny", message: "none" }) },
  );
  const consume = (async () => {
    for await (const _frame of runtime) {
    }
  })();
  runtime.send({ message: "go", uuid: crypto.randomUUID() });
  runtime.finishInput();
  await consume;
  const sent = JSON.stringify(judgeContext(fake.requests[0]?.body ?? {}));
  expect(sent).toContain("Bash(git *add *.env)");
  expect(sent).toContain(`${cwd}/`);
  // What a session's start counts is what is sent, and no less.
  const rules = workspaceRules(cwd, { auto: true });
  const counted = rulesSize(rules, platformAutoMode(false, rules.allow), {
    cwd,
    claudeConfigDir: home,
  });
  expect(counted).toBeLessThan(RULES_SIZE);
  expect(counted).toBeGreaterThanOrEqual(Buffer.byteLength(sent));
  expect(counted).toBeLessThan(sent.length * 1.05);
  // Refusals that fill the set size are still one argument Linux takes.
  const argument = rules.deny.filter(isShellRule).join(",").length;
  expect(argument + RULES_SIZE - counted).toBeLessThan(128 * 1024);
}, 60_000);

// The narrowed shell allow leaves the rules a person adds alone: a shell line
// allowed for the session runs unjudged again, as it did before.
test("auto: a shell line a person allowed for the session runs without the classifier", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "judged-session-" });
  const { home, workspace } = isolated;
  // Blocked twice; the third block in a row falls back to a person.
  const ids = ["blocked_1", "blocked_2", "allowed_for_session", "again"];
  const results = new Map<string, string>();
  server = startFakeAnthropicServer((request) => {
    const messages = (request.body.messages ?? []) as Array<{
      content?: unknown;
      role?: string;
    }>;
    for (const message of messages) {
      if (message.role !== "user" || !Array.isArray(message.content)) continue;
      for (const block of message.content as Array<{
        content?: unknown;
        tool_use_id?: string;
        type?: string;
      }>) {
        if (block.type === "tool_result" && block.tool_use_id !== undefined) {
          results.set(block.tool_use_id, JSON.stringify(block.content));
        }
      }
    }
    const done = messages.filter(
      (message) =>
        message.role === "assistant" &&
        Array.isArray(message.content) &&
        message.content.some(
          (block) => (block as { type?: string }).type === "tool_use",
        ),
    ).length;
    const id = ids[done];
    if (id === undefined) return textReply("done");
    return {
      ...toolReply("Bash", { command: "git status" }, `toolu_${id}`),
      flagged: true,
    };
  });
  const asked: string[] = [];
  const runtime = new ClaudeSdkRuntime({
    endpoints: [server.url],
    models: [MODEL],
  }).start(
    {
      claudeConfigDir: home,
      correlationId: "judged-session",
      cwd: workspace,
      home,
      maxTurns: ids.length + 3,
      mode: "new",
      model: MODEL,
      permissionMode: "auto",
      profile: {
        kind: "anthropic",
        endpoint: server.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      tools: ["Bash"],
    },
    {
      onPermission: async (request) => {
        asked.push(request.toolUseId);
        return {
          behavior: "allow",
          updatedPermissions: sessionRuleUpdate([
            { toolName: "Bash", ruleContent: "git status" },
          ]),
        };
      },
    },
  );
  const consume = (async () => {
    for await (const _ of runtime) {
      // drained
    }
  })();
  runtime.send({ message: "go", uuid: crypto.randomUUID() });
  runtime.finishInput();
  await consume;
  expect(asked).toEqual(["toolu_allowed_for_session"]);
  for (const id of ["blocked_1", "blocked_2"]) {
    expect(results.get(`toolu_${id}`)).toContain("auto mode classifier");
  }
  expect(results.get("toolu_again")).not.toMatch(/classifier|denied/);
}, 120_000);
