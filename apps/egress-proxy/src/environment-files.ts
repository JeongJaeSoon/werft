import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { judgeEntryRequest } from "@werft-ai/system/entry-rules";
import {
  type FetchedFileList,
  fetchedFileAt,
} from "@werft-ai/system/fetched-files";
import { egressTraceIdOf } from "./denial-report.ts";
import { compareFiles } from "./environment-compare.ts";
import {
  addressless,
  agrees,
  type EnvironmentFile,
  exchange,
  kept as keptOf,
  MAY_BE_ABSENT,
  type Sent,
  toldOf,
  whole,
} from "./environment-exchange.ts";
import type { RefusalJournal } from "./environment-witness.ts";
import type { ForwardAllow, ForwardQuestion } from "./forward-allow.ts";
import type { ProxyLogger } from "./logger.ts";
import { normalizeHost } from "./policy.ts";
import { reasonPhrase } from "./proxy-words.ts";
import type { ProxyAuthorization } from "./request.ts";
import { unawaited } from "./unawaited.ts";
import type { Unlisted, UnlistedOpen } from "./unlisted.ts";

/**
 * What a repository's preparation downloads from beside the package
 * registries. Its requests do not go out as a session's do: this proxy sends
 * each as its own, reads only, and keeps of each what came and what says that
 * it is what it should be: Werft's list of files, or that the workspace allows
 * the address and the same comes again. What nothing says it of is not given.
 *
 * None of it knows a tool, a package manager or a host.
 */

/** A preparation, by the trace id and address its requests come with. */
export type Preparing = { id: string; token: string; client: string };

/** More addresses than the API keeps of one preparation: it is not kept. */
const FILES_MAX = 2_001;
const PREPARATIONS_KEPT = 8;
const REDIRECTS = 10;
const ASK_TIMEOUT_MS = 5_000;
const LOOKUP_MS = 10_000;
const TRIAL_MS = 90_000;
const FILES_TOLD_AT_ONCE = 50;
const READS = new Set(["GET", "HEAD"]);
const WORST_FIRST = ["blocked", "unverified", "compared", "listed"];
const EVERY_READ = { kind: "allow", methods: null, pathPatterns: [] } as const;

/** Why an address is not read: nobody opens it, or nobody could say. */
type Shut = "shut" | "unanswered";
type Reached = {
  /** The workspace allows its sessions the address. */
  allowed: UnlistedOpen | Shut;
  /** The address by itself, for a file whose contents are known. */
  anyone(): Promise<UnlistedOpen | Shut>;
};

type Asked = Preparing & {
  method: string;
  url: string;
  userAgent: string | null;
  accept: string | null;
  /** It came with a login, which goes no further. */
  loggedIn: boolean;
  done: { passed(): void; refused(r: { kind: "unanswered" }): void };
};

const keyOf = (file: EnvironmentFile) =>
  JSON.stringify([file.method, file.url, file.userAgent, file.accept]);

export type EnvironmentFiles = ReturnType<typeof createEnvironmentFiles>;

export function createEnvironmentFiles(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  journal: RefusalJournal;
  forwardAllow: ForwardAllow;
  fetchedFiles(): FetchedFileList | null;
  /** What a test sends through instead. */
  sending?: Parameters<typeof exchange>[3];
}) {
  const { logger, journal, forwardAllow, sending } = options;
  const kept = new Map<
    string,
    { of: Preparing; files: Map<string, EnvironmentFile> }
  >();
  const waiting = new Map<string, Asked>();
  const comparing = new Map<string, Promise<Compared>>();
  let wired: {
    open: Unlisted["open"];
    isOwn(address: string): boolean;
  } | null = null;

  const post = (path: string, body: unknown) =>
    fetch(new URL(path, options.authorizerUrl), {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });

  /** The worst that was said of a request stands, and two answers are one unknown. */
  function keep(of: Preparing, file: EnvironmentFile): void {
    let held = kept.get(of.id);
    if (held === undefined) {
      held = { of, files: new Map() };
      kept.set(of.id, held);
      const [oldest] = kept.keys();
      if (kept.size > PREPARATIONS_KEPT && oldest !== undefined) {
        kept.delete(oldest);
      }
    }
    const key = keyOf(file);
    const before = held.files.get(key);
    if (before === undefined) {
      if (held.files.size < FILES_MAX) held.files.set(key, file);
      return;
    }
    const worse =
      WORST_FIRST.indexOf(file.verdict) < WORST_FIRST.indexOf(before.verdict);
    if (worse) held.files.set(key, file);
    else if (
      before.verdict === "compared" &&
      file.verdict === "compared" &&
      !agrees(before, file)
    ) {
      held.files.set(key, { ...file, verdict: "unverified" });
    }
  }

  /** Asked at every address anew, each a redirect leads to among them. */
  async function reach(
    url: URL,
    method: string,
    of: Omit<Preparing, "id">,
    comparing?: true,
  ): Promise<Reached | Shut> {
    if (wired === null || !/^https?:$/.test(url.protocol)) return "shut";
    // What it would log in with is nobody's to keep or to send again.
    if (url.username !== "" || url.password !== "") return "shut";
    const { open, isOwn } = wired;
    const host = normalizeHost(url.hostname);
    const port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
    const question: ForwardQuestion = {
      token: of.token,
      client: of.client,
      host,
      port,
      ...(comparing ? { comparing, apiConnections: true } : {}),
    };
    const answer = await forwardAllow.ask(question);
    if (answer.kind === "unanswered" || answer.kind === "unread") {
      return "unanswered";
    }
    if (answer.kind === "deny" || answer.kind === "older") return "shut";
    // A key goes to the address, which nothing sent from here carries.
    if (answer.grant.connection !== undefined) return "shut";
    const { rules = [], readsOnly: _, ...grant } = answer.grant;
    const asked = {
      methods: [method],
      path: url.pathname,
      rawPath: url.pathname,
    };
    const passes = (by: typeof rules) => judgeEntryRequest(by, asked).pass;
    const blocks = rules.filter(({ kind }) => kind === "block");
    if (!passes([EVERY_READ, ...blocks])) return "shut";
    const to = async (by: typeof grant): Promise<UnlistedOpen | Shut> => {
      const deadline = Date.now() + LOOKUP_MS;
      const opened = await open(
        { kind: "forward", host, port, proxyAuthorization: () => undefined },
        question,
        by,
        () => deadline - Date.now(),
      );
      if (opened.kind === "reply") {
        return opened.status === 403 ? "shut" : "unanswered";
      }
      return opened.decision.addresses.some(isOwn) ? "shut" : opened;
    };
    const opened = answer.kind === "allow" || answer.opened;
    return {
      allowed:
        opened && (rules.length === blocks.length || passes(rules))
          ? await to(grant)
          : "shut",
      // No key of anyone's goes with it, and its contents are held to the list.
      anyone: () => to({ ...grant, network: "public", credentialHosts: [] }),
    };
  }

  /** A listed file, through whatever its address redirects to. */
  async function listedFile(
    asked: Asked,
    sha256: string,
    signal: AbortSignal,
  ): Promise<Answered> {
    let url = new URL(asked.url);
    for (let hop = 0; hop <= REDIRECTS; hop += 1) {
      const at = await reach(url, asked.method, asked);
      const via = typeof at === "string" ? at : await at.anyone();
      if (typeof via === "string") return refusedFor(via);
      const sent = await exchange({ ...asked, url }, via, signal, sending);
      if (sent === null) return { verdict: "unanswered" };
      const { status } = sent.response;
      if (sent.next === null) {
        if (status === 200 && sent.plain) {
          return { sent, verdict: "listed", sha256 };
        }
        // Nothing came of it that could have been kept.
        return {
          sent,
          verdict: MAY_BE_ABSENT.has(status) ? null : "unverified",
        };
      }
      await sent.response.body?.cancel();
      url = sent.next;
    }
    return { verdict: "unverified" };
  }

  type Answered = {
    sent?: Sent;
    /** Null where nothing was given that could be kept. */
    verdict: EnvironmentFile["verdict"] | "unanswered" | null;
    reason?: EnvironmentFile["reason"];
    /** What its contents are to be. */
    sha256?: string;
  };
  const refusedFor = (shut: Shut): Answered => ({
    verdict: shut === "shut" ? "unverified" : shut,
  });

  async function judged(asked: Asked, signal: AbortSignal): Promise<Answered> {
    if (!READS.has(asked.method)) return { verdict: "unverified" };
    const url = new URL(asked.url);
    const known = fetchedFileAt(options.fetchedFiles(), url);
    if (known?.state === "withdrawn") {
      return { verdict: "blocked", reason: "withdrawn" };
    }
    if (known !== undefined) return listedFile(asked, known.sha256, signal);
    const at = await reach(url, asked.method, asked);
    const via = typeof at === "string" ? at : at.allowed;
    if (typeof via === "string") return refusedFor(via);
    const sent = await exchange({ ...asked, url }, via, signal, sending);
    if (sent === null) return { verdict: "unanswered" };
    const { status } = sent.response;
    const same =
      (status === 200 && sent.plain && sent.framed) ||
      sent.next !== null ||
      // To one that logs in, it may be there.
      (MAY_BE_ABSENT.has(status) && !asked.loggedIn);
    return { sent, verdict: same ? "compared" : "unverified" };
  }

  /** One request from its judgement to the last byte of its answer. */
  async function serve(asked: Asked, socket: Socket): Promise<void> {
    const gone = new AbortController();
    socket.on("close", () => gone.abort());
    const { method, url, userAgent, accept } = asked;
    const tell = (
      file: Partial<EnvironmentFile> & Pick<EnvironmentFile, "verdict">,
    ) =>
      keep(asked, {
        reason: null,
        method,
        url,
        userAgent,
        accept,
        status: null,
        location: null,
        told: null,
        sha256: null,
        ...file,
      });
    const refuse = (status: number, why: string) =>
      socket.end(
        `HTTP/1.1 ${status} ${reasonPhrase(status)}\r\ncontent-type: text/plain; charset=utf-8\r\ncontent-length: ${why.length + 1}\r\nconnection: close\r\n\r\n${why}\n`,
      );
    let answered: Answered;
    try {
      answered = await judged(asked, gone.signal);
    } catch (error) {
      if (gone.signal.aborted) return;
      answered = { verdict: "unanswered" };
      logger.warn("A preparation's download failed", {
        host: new URL(url).host,
        error,
      });
    }
    const { sent, verdict, reason = null } = answered;
    if (verdict === "unanswered") {
      asked.done.refused({ kind: "unanswered" });
      refuse(503, "The address did not answer.");
      return;
    }
    if (sent === undefined) {
      if (verdict !== null) tell({ verdict, reason });
      asked.done.passed();
      refuse(
        403,
        "Werft cannot verify this file while it prepares a repository.",
      );
      return;
    }
    const { response, next } = sent;
    const told = toldOf(method, response);
    const length = response.headers.get("content-length");
    const bodied = method !== "HEAD" && response.body !== null;
    socket.write(
      `HTTP/1.1 ${response.status} ${reasonPhrase(response.status)}\r\n${[
        ...told,
        ...(next === null ? [] : [["location", next.href] as const]),
        ...(bodied && length !== null
          ? [["content-length", length] as const]
          : []),
        ...(bodied && length === null
          ? [["transfer-encoding", "chunked"] as const]
          : []),
        ...(bodied || method === "HEAD"
          ? []
          : [["content-length", "0"] as const]),
      ]
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join("")}connection: close\r\n\r\n`,
    );
    const give = async (chunk: Uint8Array) => {
      if (length === null) socket.write(`${chunk.byteLength.toString(16)}\r\n`);
      const more = socket.write(chunk);
      if (length === null) socket.write("\r\n");
      if (!more) await once(socket, "drain", { signal: gone.signal });
    };
    try {
      // Its last piece waits until the whole is known to be what it should.
      const { sha256, last } = await whole(bodied ? response.body : null, give);
      if (answered.sha256 !== undefined && method === "GET") {
        if (sha256 !== answered.sha256) {
          tell({ verdict: "blocked", reason: "differs", status: 200, sha256 });
          asked.done.passed();
          socket.destroy();
          return;
        }
      }
      if (verdict !== null) {
        tell({ verdict, ...keptOf(method, sent, sha256) });
      }
      asked.done.passed();
      if (last !== null) await give(last);
      socket.end(bodied && length === null ? "0\r\n\r\n" : "");
    } catch {
      // Cut short by either side: nobody has the whole of it.
      asked.done.refused({ kind: "unanswered" });
      socket.destroy();
    }
  }

  // Where the forward port sends a preparation's request on to, in place of
  // its address: this process alone reaches it, with an id said only here.
  const server = createServer((socket) => {
    let head = "";
    const read = (chunk: Buffer) => {
      head += chunk.toString("latin1");
      if (!head.includes("\r\n\r\n")) return;
      socket.off("data", read);
      // What it sends of a body is read and goes nowhere.
      socket.resume();
      const id = head.split(" ", 2)[1]?.slice(1) ?? "";
      const asked = waiting.get(id);
      waiting.delete(id);
      if (asked === undefined) socket.destroy();
      else {
        unawaited(
          logger,
          "preparation download",
          () => serve(asked, socket),
          () => socket.destroy(),
        );
      }
    };
    socket.on("data", read);
    socket.on("error", () => socket.destroy());
  });

  /** What a preparation downloaded, downloaded again once its commands ended. */
  async function trial(id: string, withinMs: number): Promise<boolean> {
    const held = kept.get(id);
    if (held === undefined) return true;
    const files = [...held.files.values()].filter(
      ({ verdict }) => verdict === "compared",
    );
    const answers = await compareFiles({
      files,
      reach: allowedOnly(held.of),
      signal: AbortSignal.timeout(withinMs),
      sending,
    });
    let complete = true;
    for (const file of files) {
      const answer = answers.get(file);
      if (answer === "same") continue;
      // Without an answer it is tried again; one too slow never will be quick.
      if (answer === "unanswered") complete = false;
      else held.files.set(keyOf(file), { ...file, verdict: "unverified" });
    }
    return complete;
  }

  const allowedOnly =
    (of: Omit<Preparing, "id">, comparing?: true) =>
    async (url: URL, method: string): Promise<UnlistedOpen | Shut> => {
      const at = await reach(url, method, of, comparing);
      return typeof at === "string" ? at : at.allowed;
    };

  async function compared(of: Preparing): Promise<Compared> {
    const response = await post(ENVIRONMENT_COMPARISONS_PATH, of);
    if (response.status !== 200) {
      await response.body?.cancel();
      return "unsure";
    }
    const { files, within_ms } = (await response.json()) as {
      files: EnvironmentFile[];
      within_ms: number;
    };
    const answers = await compareFiles({
      files,
      reach: allowedOnly(of, true),
      signal: AbortSignal.timeout(Math.max(1, within_ms)),
      untilOneIsNot: true,
      sending,
    });
    const said = new Set(files.map((file) => answers.get(file)));
    if (said.has("differs")) {
      const told = await post(ENVIRONMENT_COMPARISONS_PATH, {
        ...of,
        differs: true,
      });
      await told.body?.cancel();
      return "differs";
    }
    return [...said].every((one) => one === "same") ? "same" : "unsure";
  }

  return {
    /** With what this process alone knows: what it may dial, and its own addresses. */
    async start(with_: NonNullable<typeof wired>): Promise<void> {
      wired = with_;
      server.listen(0, "127.0.0.1");
      server.unref();
      await once(server, "listening");
    },
    stop: () => void server.close(),

    /** Where the request goes in place of its address, and as what. */
    take(
      of: Preparing,
      request: { head: string; host: string; port: number; inspected?: true },
    ): { head: string; port: number } {
      const [line = "", ...rest] = request.head.split("\r\n");
      const [method = "", target = "/"] = line.split(" ");
      const headerOf = (name: string) =>
        rest
          .find((one) => one.toLowerCase().startsWith(`${name}:`))
          ?.slice(name.length + 1)
          .trim() ?? null;
      const scheme = request.inspected ? "https" : "http";
      const host = request.host.includes(":")
        ? `[${request.host}]`
        : request.host;
      const id = randomUUID();
      waiting.set(id, {
        ...of,
        method,
        url: addressless(
          new URL(`${scheme}://${host}:${request.port}${target}`),
        ),
        userAgent: headerOf("user-agent"),
        accept: headerOf("accept"),
        loggedIn: ["authorization", "cookie"].some((name) => headerOf(name)),
        done: journal.asked(of.client),
      });
      return {
        head: [`${method} /${id} HTTP/1.1`, ...rest].join("\r\n"),
        port: (server.address() as { port: number }).port,
      };
    },

    /**
     * Tells the API all that was seen of a preparation, once what is compared
     * came again the same. False where some of it is not known, or not told.
     */
    async tell({
      id,
      instance,
      ranMs,
      taken,
    }: {
      id: string;
      instance: string;
      ranMs: number;
      /** The API takes them: one from before the files does not. */
      taken: boolean;
    }): Promise<boolean> {
      const held = kept.get(id);
      if (held === undefined) return true;
      if (!taken) return false;
      const complete = await trial(id, Math.min(ranMs / 4, TRIAL_MS));
      const files = [...held.files.values()];
      for (let at = 0; at < files.length; at += FILES_TOLD_AT_ONCE) {
        const response = await post(ENVIRONMENT_FILES_PATH, {
          id,
          instance,
          files: files.slice(at, at + FILES_TOLD_AT_ONCE),
        });
        await response.body?.cancel();
        if (!response.ok) throw new Error(`answered ${response.status}`);
      }
      return complete;
    },
    forget: (id: string) => void kept.delete(id),

    /**
     * Whether what a session is to start from still is what comes from where
     * it was downloaded, asked by the session's worker through this proxy.
     */
    async compares(
      request: { id: string; proxyAuthorization: ProxyAuthorization },
      client: string,
    ): Promise<Compared> {
      const token = egressTraceIdOf(request.proxyAuthorization());
      if (token === undefined) return "unsure";
      const of = { id: request.id, token, client };
      const key = JSON.stringify(of);
      const asking =
        comparing.get(key) ??
        compared(of)
          .catch((error: unknown) => {
            logger.warn("A prepared environment not compared", { error });
            return "unsure" as const;
          })
          .finally(() => comparing.delete(key));
      comparing.set(key, asking);
      return asking;
    },
  };
}

export type Compared = "same" | "differs" | "unsure";

export const ENVIRONMENT_FILES_PATH = "/environment-files";
export const ENVIRONMENT_COMPARISONS_PATH = "/environment-comparisons";
