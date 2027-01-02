import { createHash } from "node:crypto";
import { basename } from "node:path";
import {
  DEFAULT_USER_LOCALE,
  type SentFileKept,
  TURN_CONVERSATION_HIDDEN_REASON,
  type UncheckedWhy,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  CHANNEL_READ_WITHHELD_REASON,
  CHANNEL_SHARED_CODE,
  CODE_CHANNEL_AUDIENCE_CODE,
  LOOK_AROUND_SHARING_UNCONFIRMED_CODE,
  mayPost,
  type SentFile,
  type SentFilesDue,
  type SentFilesHeld,
  type SentFilesStore,
  type SurfaceOutboxWriter,
  sentFilesNoticeKey,
  sentFilesPostKey,
} from "@werft-ai/platform";
import { SlackApiError, SlackRateLimitedError } from "./slack-api-error.ts";
import {
  type CodeChannelGate,
  codeChannelFact,
} from "./slack-code-channel-gate.ts";
import type { createSlackFileUploader } from "./slack-file-api.ts";
import { homeLinkButton } from "./slack-home-view.ts";
import { type SlackInboxLogger, slackInboundBackoffMs } from "./slack-inbox.ts";
import {
  createSlackMayTell,
  placeSharing,
  type SlackMayTellDeps,
} from "./slack-may-tell.ts";
import { sessionUrl } from "./slack-outbox-render.ts";
import { SLACK_SEND_MAX_ATTEMPTS } from "./slack-send-result.ts";
import { slackWerftSaid } from "./slack-werft-said.ts";

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What a thread is told of files that are not under their answer. */
export const SLACK_SENT_FILES_MESSAGES: Record<
  UserLocale,
  Record<"unsent" | "unsure" | "shared", (n: number) => string>
> = {
  ko: {
    unsent: (n) =>
      `파일 ${n}개는 Slack에 올리지 못했어요. 이유는 세션에서 볼 수 있어요`,
    unsure: (n) =>
      `파일 ${n}개가 Slack에 올라갔는지 확인하지 못했어요. 세션에서 볼 수 있어요`,
    shared: (n) => `만든 파일이 ${n}개 있어요. 세션에서 볼 수 있어요`,
  },
  ja: {
    unsent: (n) =>
      `ファイル${n}件はSlackに投稿できませんでした。理由はセッションで確認できます`,
    unsure: (n) =>
      `ファイル${n}件がSlackに投稿されたか確認できませんでした。セッションで見られます`,
    shared: (n) => `作成したファイルが${n}件あります。セッションで見られます`,
  },
  en: {
    unsent: (n) =>
      `${count(n, "file")} could not be posted to Slack. The session shows why`,
    unsure: (n) =>
      `I couldn't confirm that ${count(n, "file")} reached Slack. You can see them in the session`,
    shared: (n) =>
      `The work made ${count(n, "file")}. You can see them in the session`,
  },
};

/** The same, over a line for each that names it. */
const NAMED: Record<UserLocale, (n: number) => string> = {
  ko: (n) => `파일 ${n}개는 Slack에 올리지 못했어요`,
  ja: (n) => `ファイル${n}件はSlackに投稿できませんでした`,
  en: (n) => `${count(n, "file")} could not be posted to Slack`,
};

/** Why a file stayed out, next to its name. */
const REASONS: Record<UserLocale, Partial<Record<SentFileKept, string>>> = {
  ko: {
    secret: "이름이나 내용에 비밀 값으로 보이는 것이 있어요",
    unchecked: "비밀 값이 있는지 끝까지 확인하지 못했어요",
    too_large: "세션에 보관할 수 있는 크기보다 커요",
    missing: "작업이 끝났을 때 파일이 없었어요",
    no_permission: "에이전트의 Slack 앱에 파일을 올릴 권한이 없어요",
    refused: "이번에는 올리지 못했어요",
  },
  ja: {
    secret: "名前か内容に、シークレットと思われる値が含まれています",
    unchecked: "シークレットの値がないか、最後まで確認できませんでした",
    too_large: "セッションに保管できるサイズを超えています",
    missing: "作業が終わったときにファイルがありませんでした",
    no_permission:
      "エージェントのSlackアプリにファイルを投稿する権限がありません",
    refused: "今回は投稿できませんでした",
  },
  en: {
    secret: "its name or contents have what looks like a secret value",
    unchecked: "it could not be fully checked for secret values",
    too_large: "it is too large to keep in the session",
    missing: "it was not there when the work ended",
    no_permission: "the agent's Slack app has no permission to post files",
    refused: "it could not be posted this time",
  },
};

/** The same of one not checked, where its worker said what kept it from that. */
const UNCHECKED: Record<UserLocale, Record<UncheckedWhy, string>> = {
  ko: {
    locked: "암호가 걸려 있어 비밀 값이 있는지 확인하지 못했어요",
    too_large: "너무 커서 비밀 값이 있는지 끝까지 확인하지 못했어요",
    form: "비밀 값이 있는지 확인할 수 없는 형식이에요",
  },
  ja: {
    locked:
      "パスワードが付いているため、シークレットの値がないか確認できませんでした",
    too_large:
      "大きすぎるため、シークレットの値がないか最後まで確認できませんでした",
    form: "シークレットの値がないか確認できない形式です",
  },
  en: {
    locked: "it has a password, so it could not be checked for secret values",
    too_large: "it is too large to be fully checked for secret values",
    form: "it is in a format that cannot be checked for secret values",
  },
};

/** A file's name as code, so that nothing in it reads as Slack's markup. */
const nameAsCode = (path: string) =>
  `\`${basename(path)
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ")
    .replaceAll("`", "'")
    .slice(0, 100)
    .replace(/[\uD800-\uDBFF]$/, "")}\``;

/** The button to files whose channel does not take them. */
const GET_FILES: Record<UserLocale, string> = {
  ko: "Werft에서 파일 받기",
  ja: "Werftでファイルを受け取る",
  en: "Get the files in Werft",
};

/** How a kept file is told of; one with no answer, or stopped, is not. */
const TOLD_AS: Record<SentFileKept, "unsent" | "unsure" | "shared" | null> = {
  secret: "unsent",
  unchecked: "unsent",
  too_large: "unsent",
  missing: "unsent",
  withheld: "unsent",
  no_permission: "unsent",
  refused: "unsent",
  unsure: "unsure",
  shared: "shared",
  no_answer: null,
  stopped: null,
};

/** Why the post that shows files never went, by what its row ended in. */
const KEPT_BY_CODE: Readonly<Record<string, SentFileKept>> = {
  [CHANNEL_SHARED_CODE]: "shared",
  [LOOK_AROUND_SHARING_UNCONFIRMED_CODE]: "shared",
  [CHANNEL_READ_WITHHELD_REASON]: "withheld",
  channel_read_unconfirmed: "withheld",
  [CODE_CHANNEL_AUDIENCE_CODE]: "withheld",
  not_addressed: "no_answer",
  [TURN_CONVERSATION_HIDDEN_REASON]: "no_answer",
  missing_scope: "no_permission",
};

const RUNNING_LOOK_MS = 60_000;
/** How long a completed turn's worker has to tell what it made of its files. */
export const SENT_FILES_CHECK_WAIT_MS = 10 * 60_000;
/** How long an answer is waited for: the thread's report mode may hold it. */
export const SENT_FILES_ANSWER_WAIT_MS = 24 * 60 * 60_000;

const waitsOf = (endedForMs: number) =>
  Math.min(60_000, Math.max(1_000, endedForMs / 10));

export type SlackSentFilesDeps = SlackMayTellDeps & {
  store: SentFilesStore;
  outbox: Pick<SurfaceOutboxWriter, "enqueue">;
  /** The bytes of a checkpoint's object; undefined for one no longer kept. */
  read: (
    object: NonNullable<SentFile["object"]>,
  ) => Promise<Uint8Array | undefined>;
  upload: ReturnType<typeof createSlackFileUploader>;
  botToken: (workspaceId: string, slackAppId: string) => Promise<string | null>;
  codeChannels: Pick<CodeChannelGate, "ofRow">;
  consoleOrigin: string | null;
  logger: Pick<SlackInboxLogger, "warn">;
  limit: number;
  leaseMs: number;
};

/**
 * One pass over the files agents picked to go under their answers. An answer
 * goes first; once Slack has it, whoever may read it is judged again as the
 * answer was, the bytes go to Slack where nobody sees them, and one outbox row
 * shows them all, judged once more as it goes. What stays out is told of under
 * the answer, each by name with why it did, where the answer may be read still;
 * else by number alone, and the session's page says the rest to who may read it.
 */
export async function postSlackSentFiles(
  deps: SlackSentFilesDeps,
): Promise<number> {
  const mayTell = createSlackMayTell(deps);

  type Answer = NonNullable<SentFilesDue["answer"]>;
  /** Null when the files may go; `sure` is false when Slack did not say. */
  const heldAt = async (
    answer: Answer,
  ): Promise<{ kept: SentFileKept; sure: boolean } | null> => {
    const may = await mayPost({
      kind: "file_post",
      toOnePerson: false,
      sharing: (as) => placeSharing(deps, answer, as),
      told: async () => (answer.told === null ? "yes" : mayTell(answer.told)),
      code_channel: async () =>
        codeChannelFact(
          (await deps.codeChannels.ofRow(answer.id))?.may ?? "yes",
        ),
      // Its row says so itself, and is asked as it goes.
      members_only: async () => "yes",
    });
    return may.may === "send"
      ? null
      : {
          kept: may.by === "sharing" ? "shared" : "withheld",
          sure: may.may === "hold",
        };
  };

  const uploadOf = async (answer: Answer, file: SentFile) => {
    const token = await deps.botToken(answer.workspaceId, answer.appId);
    if (token === null || file.object === null) return null;
    const bytes = await deps.read(file.object);
    if (
      bytes === undefined ||
      createHash("sha256").update(bytes).digest("hex") !== file.object.sha256
    ) {
      return null;
    }
    return deps.upload(token, { name: basename(file.path), bytes });
  };

  const place = (answer: Answer) => ({
    workspaceId: answer.workspaceId,
    agentId: answer.agentId,
    appId: answer.appId,
    installationId: answer.installationId,
    channelId: answer.channelId,
    threadTs: answer.threadTs,
    sessionLinkId: answer.sessionLinkId,
    surfaceUserId: null,
  });

  const step = async (due: SentFilesDue): Promise<void> => {
    const { store } = deps;
    const { answer, post, endedForMs } = due;
    const files = due.files.map((file) => ({ ...file }));
    const at = (...states: SentFile["state"][]) =>
      files.filter((file) => states.includes(file.state));
    const keep = async (which: SentFile[], kept: SentFileKept) => {
      await store.change(
        due,
        which.map(({ id }) => ({ id, kept })),
      );
      for (const file of which) Object.assign(file, { state: "kept", kept });
    };
    const failed = (retryAfterMs = 0) =>
      store.putOff(
        due,
        Math.max(retryAfterMs, slackInboundBackoffMs(due.tries + 1)),
        true,
      );
    const lastTry = due.tries + 1 >= SLACK_SEND_MAX_ATTEMPTS;
    const left = () => at("picked", "clear", "uploaded");
    // Tells the thread of what stayed out, once, and ends the turn's files.
    const end = async () => {
      const by = { unsent: 0, unsure: 0, shared: 0 };
      for (const { kept } of files) {
        const as = kept === null ? null : TOLD_AS[kept];
        if (as !== null) by[as] += 1;
      }
      if (
        answer?.sessionLinkId != null &&
        by.unsent + by.unsure + by.shared > 0
      ) {
        const locale = answer.body.locale ?? DEFAULT_USER_LOCALE;
        // A name is the session's word: it is told where the files could have
        // gone, and as the answer is.
        const named =
          by.unsent > 0 &&
          by.shared === 0 &&
          answer.stands &&
          files.every(({ kept }) => kept !== "withheld") &&
          (await heldAt(answer)) === null;
        const says = {
          ...SLACK_SENT_FILES_MESSAGES[locale],
          ...(named && { unsent: NAMED[locale] }),
        };
        const link_url = sessionUrl(deps.consoleOrigin, due.sessionId);
        const text = [
          ...(["shared", "unsent", "unsure"] as const).flatMap((as) =>
            by[as] === 0 ? [] : [says[as](by[as])],
          ),
          ...(named ? files : []).flatMap(({ path, kept, uncheckedWhy }) => {
            const why =
              kept === "unchecked" && uncheckedWhy !== null
                ? UNCHECKED[locale][uncheckedWhy]
                : kept === null
                  ? undefined
                  : REASONS[locale][kept];
            return why === undefined ? [] : [`• ${nameAsCode(path)}: ${why}`];
          }),
        ].join("\n");
        const tells =
          by.unsent + by.unsure > 0
            ? "answer.files_left_out"
            : "answer.files_on_web";
        await deps.outbox.enqueue({
          ...place(answer),
          kind: "failure_notice",
          // A number alone is not the session's word, so it is not held as one.
          ...(named
            ? {
                sessionId: due.sessionId,
                sources: answer.sources ?? null,
                sourcesTurn: due.turn,
              }
            : { sessionId: null }),
          body: {
            tells,
            text,
            locale,
            ...(link_url !== undefined && { link_url }),
            ...(link_url !== undefined &&
              by.shared > 0 && {
                blocks: [
                  ...(slackWerftSaid(tells, text) ?? []),
                  {
                    type: "actions",
                    elements: [homeLinkButton(GET_FILES[locale], link_url)],
                  },
                ],
              }),
          },
          dedupeKey: sentFilesNoticeKey(answer.sessionLinkId, due.turn),
        });
      }
      await store.over(due);
    };

    // What became of those its post was to show, once it is known.
    const posted = async (post: NonNullable<SentFilesDue["post"]>) => {
      if (post.status === "sent") {
        await store.change(
          due,
          at("uploaded").map(({ id }) => ({ id, posted: true as const })),
        );
        for (const file of at("uploaded")) file.state = "posted";
      } else if (post.status === "uncertain") {
        await keep(at("uploaded"), "unsure");
      }
    };
    // Ends the turn's files and tells its thread nothing.
    const drop = async (held: SentFilesHeld) => {
      await keep(left(), held === "stopped" ? "stopped" : "no_answer");
      return store.over(due);
    };

    if (due.turnState === "running") {
      return store.putOff(due, RUNNING_LOOK_MS, false);
    }
    if (due.held !== null) {
      if (post?.status === "sending") return store.putOff(due, 1_000, false);
      if (post !== null) await posted(post);
      return drop(due.held);
    }
    if (due.turnState === "ended") {
      await keep(left(), "no_answer");
      return end();
    }
    if (at("picked").length > 0) {
      if (endedForMs < SENT_FILES_CHECK_WAIT_MS) {
        return store.putOff(due, waitsOf(endedForMs), false);
      }
      deps.logger.warn("A worker never told what it made of a turn's files", {
        session_id: due.sessionId,
        turn_id: due.turn,
        files: at("picked").length,
      });
      await keep(at("picked"), "unchecked");
    }
    if (answer === null || ["pending", "sending"].includes(answer.status)) {
      if (endedForMs < SENT_FILES_ANSWER_WAIT_MS) {
        return store.putOff(due, waitsOf(endedForMs), false);
      }
    }
    if (answer?.status !== "sent" || answer.sessionLinkId === null) {
      // Those held back before had no answer to be told under either.
      await keep(files, "no_answer");
      return end();
    }
    if (post !== null) {
      if (["pending", "sending"].includes(post.status)) {
        return store.putOff(due, 1_000, false);
      }
      await posted(post);
      await keep(
        at("uploaded"),
        post.status === "failed"
          ? (KEPT_BY_CODE[post.errorCode ?? ""] ?? "refused")
          : "no_answer",
      );
      return end();
    }
    if (left().length > 0) {
      if (!answer.stands) {
        await keep(left(), "no_answer");
        return end();
      }
      const held = await heldAt(answer);
      if (held !== null) {
        if (!held.sure && !lastTry) return failed();
        await keep(left(), held.kept);
        return end();
      }
    }
    // One at a time: each is whole in memory.
    for (const file of at("clear")) {
      const held = await store.held(due);
      if (held !== null) return drop(held);
      let uploadId: string | null;
      try {
        uploadId = await uploadOf(answer, file);
      } catch (error) {
        if (error instanceof SlackApiError && error.code === "missing_scope") {
          await keep(at("clear"), "no_permission");
          break;
        }
        deps.logger.warn("A session's file was not handed to Slack", {
          session_id: due.sessionId,
          error: error instanceof SlackApiError ? error.message : "not_read",
        });
        if (!lastTry) {
          return failed(
            error instanceof SlackRateLimitedError
              ? error.retryAfterSeconds * 1000
              : 0,
          );
        }
        uploadId = null;
      }
      if (uploadId === null) {
        await keep([file], "refused");
        continue;
      }
      await store.change(due, [{ id: file.id, uploadId }]);
      Object.assign(file, { state: "uploaded", uploadId });
    }
    const uploaded = at("uploaded");
    if (uploaded.length === 0) return end();
    const queued = await deps.outbox.enqueue({
      ...place(answer),
      kind: "file_post",
      sessionId: due.sessionId,
      body: {
        text: "",
        ...(answer.body.locale !== undefined && { locale: answer.body.locale }),
        files: uploaded.flatMap(({ path, uploadId }) =>
          uploadId === null ? [] : [{ id: uploadId, title: basename(path) }],
        ),
      },
      dedupeKey: sentFilesPostKey(answer.sessionLinkId, due.turn),
      sources: answer.sources ?? null,
      sourcesTurn: due.turn,
    });
    if (queued === "enqueued" || queued === "duplicate") {
      return store.putOff(due, 1_000, false);
    }
    await keep(uploaded, "no_answer");
    return end();
  };

  const claimed = await deps.store.claim({
    limit: deps.limit,
    leaseMs: deps.leaseMs,
  });
  for (const due of claimed) {
    // What throws is taken again once its lease runs out.
    await step(due).catch((error) =>
      deps.logger.warn("A turn's files were not brought on", {
        session_id: due.sessionId,
        turn_id: due.turn,
        error: error instanceof Error ? error.name : "error",
      }),
    );
  }
  return claimed.length;
}
