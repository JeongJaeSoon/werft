import { expect, test } from "bun:test";
import { join } from "node:path";
import packageJson from "../package.json" with { type: "json" };

// Minified and gzipped, as a browser downloads each entry on its own. The
// schemas and forms entries each carry zod and every contracts module: the
// contracts are not marked side-effect free, so a bundler keeps all of them.
const BUDGET_BYTES: Record<string, number> = {
  ".": 4 * 1024,
  // 141 KiB: the agent engine settings storage schemas and their validator
  // (4c) put ./schemas 141 bytes over 139, then raised it to 140. The tool call
  // audit report schemas put it 38 bytes over that, and ./forms 243 bytes over
  // its 139, so ./forms moves to 140. The session event archive settings
  // put ./schemas 2 bytes over 141, so it moves to 142. The agent list's
  // engine and channels and the session's turn time put it 26 bytes over 142,
  // so it moves to 143. The input-only validation schemas (trimmed names,
  // non-blank messages and answers, the allow-list rules) put ./forms 416
  // bytes over 140, so it moves to 141. The takeover list's agent and its
  // filter put ./schemas 58 bytes over 143, so it moves to 144. The agent's
  // published flag and the preview session fields put ./forms 416 bytes over
  // 141, so it moves to 142. The skill API's schemas put ./schemas 499 bytes
  // over 144 and ./forms 298 bytes over 142, so they move to 145 and 143.
  // The Git skill source and sync schemas put ./schemas 487 bytes over 145
  // and ./forms 257 bytes over 143, so they move to 146 and 144. The access
  // decision ask and result schemas put ./schemas 653 bytes over 146 and
  // ./forms 317 bytes over 144, so they move to 147 and 145. The Slack bot
  // allow list schemas put ./schemas 80 bytes over 147, so it moves to 148.
  // The turn requester and skill check finding schemas together put ./forms
  // 469 bytes over 145, so it moves to 146. The Slack channel lifecycle
  // events, the binding status gone and the conversation's channel state and
  // name put ./schemas 65 bytes over 148, so it moves to 149. The GitHub
  // tool descriptions that name git switch -c put ./forms 223 bytes over 146,
  // so it moves to 147. The sign-in attempt kinds and the lock_login receipt
  // with the Slack allowed bots receipt put ./schemas 1 byte over 149, so it
  // moves to 150. The conversation runtime's turn protocol put ./forms 86
  // bytes over 147, so it moves to 148. The agent list's activation and the
  // counts' inactive put ./schemas 87 bytes over 150, so it moves to 151.
  // The session's capacity wait fields and the no-capacity turn and notice
  // keys put ./forms 64 bytes over 148, so it moves to 149. The Slack
  // channel's hourly M1 cap and the agent's M1 judgment records put
  // ./schemas 271 bytes over 151, so it moves to 152. The Slack tab's
  // instruction branch head read put ./forms 52 bytes over 149, so it moves
  // to 150. The installation's GitHub webhook settings and their per-App
  // update answers fit under both. The worker's session allow check route
  // and its capability put ./schemas 17 bytes over 152, so it moves to 153.
  // The Slack notice's first version, its words in Korean and Japanese,
  // put ./schemas 31 bytes over 153 and ./forms 280 bytes over 150, so they
  // move to 154 and 151. The conversation turn's decision tools then put
  // ./forms 40 bytes over 151, so it moves to 152. The turn's
  // prepended_turn_id put ./schemas 179 bytes over 154, so it moves to 155.
  // The session list's last_turn_cut_off, its filter and the counts' cut_off
  // then fit ./schemas but put ./forms 117 bytes over 152, so it moves to 153.
  // The session detail's start_fresh_available and the start_fresh notice
  // words, on top of main's growth, put ./schemas 32 bytes over 155, so it
  // moves to 156. The worker protocol's commit outside a turn and the
  // events' after_turn mark put ./forms 73 bytes over 153, so it moves to
  // 154. The CI read tools' repository argument and their descriptions put
  // ./schemas 391 bytes over 156 and ./forms 119 bytes over 154, so they
  // move to 157 and 155. The skill repository schemas and their three
  // receipt operations put ./schemas 804 bytes over 157 and ./forms 382
  // bytes over 155, so they move to 158 and 156. Merged with main's channel
  // report mode and judgment answer filter, ./schemas is 38 bytes over 158,
  // so it moves to 159. The agent's merge switch (94S-2492) put ./forms 14
  // bytes over 156 on top of that, so it moves to 157. The session detail's
  // task (its closing rules, estimated close and closed reason) put
  // ./schemas 213 bytes over 159, so it moves to 160. The skill
  // repository's switch and its check results, on top of that, put
  // ./schemas 169 bytes over 160 and ./forms 630 bytes over 157, so they
  // move to 161 and 158. A repository skill's update notice, its
  // acknowledgement and who uses the repository's skills put ./schemas 20
  // bytes over 161 and ./forms 426 bytes over 158, so they move to 162 and
  // 159. The branded session id and its parse put ./forms 7 bytes over 159,
  // so it moves to 160. The installation status's address list state and
  // its causes, with the held model call's event code, add 112 bytes under
  // that. The agent summary's stored engine kind and its description, merged
  // with main's repository skill approval, put ./schemas 72 bytes over 162,
  // so it moves to 163. The repository skill name rules, merged with main's
  // changes, put ./forms 27 bytes over 160, so it moves to 161. Reading a
  // skill repository through the App's installation and its access route,
  // merged with main's changes, put ./schemas 67 bytes over 163, so it moves
  // to 164. The carried turn's caller-limit refusal on the answer, resume and
  // recovery decision responses add to it under that. The turn's context
  // and timing, with the finalize's context and phases they come from, put
  // ./forms 344 bytes over 161 (1,030 bytes over main), so it moves to 162;
  // ./schemas takes its 998 bytes under 164. The recent achievements' hidden
  // rows and their pull request address put ./schemas 27 bytes over 164
  // (30 bytes over main's 167,933). Main's last sixteen merges grew it by
  // 1,135 bytes, 1,009 of them the turn's context and timing, so it moves
  // to 166, about 2 KiB over main, to leave room for the next session
  // screens and skill runs rather than raise it a few bytes at a time.
  // The worker's ready field for the paths a restore left out, with its
  // path pattern and cap, put ./forms 83 bytes over main's 165,811 and 6
  // bytes over 162, so it takes 128 bytes more. The worker's memory folder
  // route, its files and the turn's memory_access put ./forms 83 bytes over
  // main's 165,934 and 1 byte over that, so it moves to 163. Refusing an
  // MCP tool in the removed card forbidden list, with the message naming
  // where to block it, put ./forms 91 bytes over main's 166,890 and 69 bytes
  // over 163, so it takes 128 bytes more. A person's own sign-in list and
  // its end-one and end-others answers put ./forms 113 bytes over main's
  // 166,998 and 71 bytes over that, so it takes 128 bytes more again. The
  // merged pull requests' file changes on the outcomes figures put ./forms
  // 20 bytes over that, so it takes 128 bytes more once more. The three
  // Slack events limits in the installation config put ./schemas 143 bytes
  // over main's 169,929 (88 over 166) and ./forms 139 bytes over main's
  // 167,265 (108 over that), so each takes 128 bytes more. Erasing an
  // earlier memory revision (its response, who erased a held revision and
  // when, its error code and receipt operation) put ./schemas 42 bytes and
  // ./forms 39 bytes over that, so each takes 128 bytes more again. A team's
  // budget usage this month (spent, reserved, the agents' stop and the
  // estimated calls) put ./schemas 135 bytes and ./forms 156 bytes over
  // that, so each takes 256 bytes more. A channel member's turn-on of a
  // stopped private channel (its action, refusal reasons and schemas) and the
  // session detail's stop binding put ./schemas 16 bytes and ./forms 40 bytes
  // over those, so each takes 128 bytes more. An agent's memory setting and
  // the workspace's memory ceiling (their responses, request, error code and
  // two receipt operations) put ./schemas 135 bytes over main's 170,583 (94
  // over that) and ./forms 46 bytes over main's 167,927 (37 over that), so
  // each takes 128 bytes more. The installation config's owner share and
  // slot hold time put ./schemas 77 bytes over main's 170,718 (43 over
  // that), so it takes 128 bytes more; ./forms takes its 81 bytes under that.
  // The installation config's long work share, long turn time and long
  // session time put ./schemas 119 bytes over main's 170,808 (47 over that)
  // and ./forms 109 bytes over main's 168,057 (102 over that), so each takes
  // 128 bytes more. The stop a worker is asked for before a turn's next tool
  // (its control kind and reason, the capability, the decline on a poll and
  // the turn's terminal reason) put ./forms 52 bytes over main's 168,166 (26
  // over that), so it takes 128 bytes more; ./schemas takes its 2 bytes
  // under that. The session's wait in the scheduler's line (its two reasons
  // and its place) and the run queue's line counts put ./schemas 209 bytes
  // over main's 170,929 (130 over that), so it takes 256 bytes more, and
  // ./forms 193 bytes over main's 168,218 (91 over that), so it takes 128
  // bytes more. The turn yield settings and the two session events of a
  // yield put ./forms 55 bytes over main's 168,411 (18 over that), so it
  // takes 128 bytes more. On top of the conversation cells setting they put
  // ./schemas at 171,269, 5 bytes over that, so it takes 128 bytes more;
  // ./forms, at 168,512, fits. The home timeline's query and items (their
  // kinds and outcomes) put ./schemas 182 bytes over that 171,269 (59 over
  // its budget) and ./forms 102 bytes over that 168,512 (38 over its
  // budget), so each takes 128 bytes more. The execution queue's last-hour
  // figures put ./schemas 46 bytes over main's 171,485 (11 over that), so
  // it takes 128 bytes more; ./forms reads them from their own subpath and
  // takes none of them. The default install of a skill and of a workspace
  // MCP server (the field on each, their requests and answers, and two
  // receipt operations) put ./forms at 168,712 (8 over), so it takes 128
  // bytes more; ./schemas, at 171,609, fits. A pending request's expired
  // flag, a message's resumed, the Slack notices that say a task stays
  // paused past its expiry and the session line for requests held past it
  // put ./schemas 331 bytes over that 171,609 (292 over its budget), so it
  // takes 384 bytes more, and ./forms 237 bytes over that 168,712 (117 over
  // its budget), so it takes 128 bytes more. The execution queue's
  // per-minute history (its three series, start and step) put ./schemas 98
  // bytes over that, so it takes 128 bytes more; ./forms takes none of it.
  // A person's own direct message topics and a topic's messages with their
  // turns put ./forms at 169,134 (174 over), so it takes 256 bytes more;
  // ./schemas, at 172,107, fits. A conversation turn's place, reason, read
  // tools and withheld flag and the turn's own read (its messages' body
  // states and answer) put ./schemas at 172,273 (113 over) and ./forms at
  // 169,272 (56 over), so each takes 128 bytes more. The conversation
  // runtime's turns at once, told with its poll and shown in the
  // installation settings, put ./schemas 24 bytes over main's 172,281 (17
  // over its budget), so it takes 128 bytes more; ./forms fits. A tool
  // result's mark for a call that never ran (`not_run`) with its reader,
  // and the reason and event of a turn that went on after a long run, put
  // ./forms 45 bytes over main's 169,336 (37 over its budget), so it takes
  // 128 bytes more; ./schemas, at 172,350, fits. A session's refused egress
  // destinations (their read, its page, the read action and whether a
  // detail's reader may read them) put ./schemas at 172,455 (39 over) and
  // ./forms at 169,494 (22 over), so each takes 128 bytes more. Why a
  // conversation turn ended with no decision (its reason values and the
  // turn item's end_reason and end_detail) put ./schemas 130 bytes over
  // main's 172,487 (73 over its budget) and ./forms 131 bytes over main's
  // 169,515 (46 over its budget), so each takes 128 bytes more. A turn
  // read's Slack message whose record is gone (its place alone) and the two
  // session wait notices set right put ./schemas 47 bytes over main's
  // 172,628 (3 over its budget), so it takes 128 bytes more; ./forms, at
  // 169,660, fits. The web DM's write and mirror resend schemas put ./forms
  // 110 bytes over main's 169,695 (77 over its budget), so it takes 128
  // bytes more; ./schemas, at 172,778, fits. The body check refusing a NUL
  // or a lone surrogate and the im:write bot scope then put ./schemas 32
  // bytes over that, at 172,810 (10 over its budget), so it takes 128 bytes
  // more; ./forms, at 169,836, fits. A DM topic's task session, for a topic
  // started in Slack that no conversation turn took, put ./forms 29 bytes
  // over main's 169,829 (2 over its budget), so it takes 128 bytes more;
  // ./schemas, at 172,926, fits. Workspace MCP servers sized rather than
  // counted (the session's byte measure, the servers left out and why, and
  // each server's `session_left_out`) with the web DM turn's Slack mirror
  // put ./schemas at 173,034 (106 over) and ./forms at 169,985 (1 over), so
  // each takes 128 bytes more. A workspace's allowed addresses (their list,
  // request and answers, and two receipt operations) put ./schemas 128 bytes
  // over main's 173,053 (125 over its budget) and ./forms 178 bytes over
  // main's 169,969 (35 over its budget), so each takes 128 bytes more. The
  // propose_task decision of an agent's own turn (its schema, what became of
  // it, and the decision tools a runtime says it knows) put ./schemas at
  // 173,302 (118 over its budget), so it takes 128 bytes more; ./forms, at
  // 170,187, fits. The worker's start bind key, with the worker capabilities
  // moved to a module of their own, put ./schemas 26 bytes over 173,308 (22
  // over its budget) and ./forms 64 bytes over 170,191 (15 over its budget),
  // so each takes those bytes and no more.
  "./schemas": 169 * 1024 + 278,
  "./forms": 166 * 1024 + 271,
};

test("every entry has a budget", () => {
  expect(Object.keys(packageJson.exports).sort()).toEqual(
    Object.keys(BUDGET_BYTES).sort(),
  );
});

for (const [entry, file] of Object.entries(packageJson.exports)) {
  test(`${entry} stays within its bundle budget`, async () => {
    // In its own process: after another suite's Bun.build in the same run
    // (openapi.test.ts), Bun 1.3.14 fails this one with EISDIR.
    const build = Bun.spawn(
      [
        process.execPath,
        "build",
        join(import.meta.dir, "..", file),
        "--target=browser",
        "--minify",
      ],
      { stdout: "pipe", stderr: "inherit" },
    );
    const code = await new Response(build.stdout).text();
    expect(await build.exited).toBe(0);
    const gzip = Bun.gzipSync(code).length;
    const budget = BUDGET_BYTES[entry] ?? 0;
    console.log(
      `bundle budget ${entry}: ${gzip} / ${budget} bytes gzip (${code.length} minified)`,
    );
    expect(gzip).toBeLessThanOrEqual(budget);
  });
}
