/**
 * A fake worker's connections through the egress proxy: the keep-alive link
 * its calls go out on one at a time, as a real worker's pooled fetch does,
 * and a download it reads slowly. Apart from fake-workers.ts so they can be
 * tested against a socket with no database.
 */
import type { Socket } from "bun";
import type { Reply } from "./worker-metrics.ts";

type Reader = { pause(): boolean; resume(): boolean };
const reader = (socket: Socket) => socket as unknown as Reader;

/**
 * One keep-alive HTTP/1.1 connection through the proxy to `target`
 * (host:port). Requests go out in order, each after the answer to the one
 * before; a connection the proxy closed is opened again by the next.
 */
export class Link {
  private socket: Socket | null = null;
  private buffer = "";
  private waiting: ((r: Reply | Error) => void) | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private over = false;
  constructor(
    private readonly proxyPort: number,
    private readonly target: string,
    private readonly opened: () => void = () => {},
  ) {}

  get connected() {
    return this.socket !== null;
  }

  /**
   * Ends the link for good, as a worker that stopped sends nothing more:
   * the request waiting for its answer fails, and those queued behind it
   * are never sent.
   */
  shut() {
    this.over = true;
    this.hangUp();
    this.waiting?.(new Error("link shut"));
    this.waiting = null;
  }

  post(path: string, token: string, body: unknown): Promise<Reply> {
    const payload = Buffer.from(JSON.stringify(body));
    return this.queue(
      `POST http://${this.target}${path} HTTP/1.1\r\n` +
        `Host: ${this.target}\r\nConnection: keep-alive\r\n` +
        "Content-Type: application/json\r\n" +
        `Authorization: Bearer ${token}\r\nContent-Length: ${payload.length}\r\n\r\n`,
      payload,
    );
  }

  get(path: string): Promise<Reply> {
    return this.queue(
      `GET http://${this.target}${path} HTTP/1.1\r\n` +
        `Host: ${this.target}\r\nConnection: keep-alive\r\n\r\n`,
      Buffer.alloc(0),
    );
  }

  private queue(head: string, payload: Buffer): Promise<Reply> {
    const next = this.chain.then(() => this.send(head, payload));
    this.chain = next.catch(() => undefined);
    return next;
  }

  // Let go of first: end() can call the close handler before it returns.
  private hangUp() {
    const socket = this.socket;
    this.socket = null;
    socket?.end();
  }

  private async open() {
    this.opened();
    this.buffer = "";
    // Each handler answers for its own socket alone: one this link has
    // already let go of closes later, and must not cut the next request.
    const socket = await Bun.connect({
      hostname: "127.0.0.1",
      port: this.proxyPort,
      socket: {
        data: (from, chunk) => {
          if (this.socket !== from) return;
          this.buffer += chunk.toString("latin1");
          this.drain();
        },
        close: (from) => this.lost(from, "connection closed"),
        error: (from) => this.lost(from, "connection error"),
      },
    });
    if (this.over) socket.end();
    else this.socket = socket;
  }

  private lost(from: Socket, why: string) {
    if (this.socket !== from) return;
    this.socket = null;
    this.waiting?.(new Error(why));
    this.waiting = null;
  }

  private drain() {
    const end = this.buffer.indexOf("\r\n\r\n");
    if (end < 0 || this.waiting === null) return;
    const head = this.buffer.slice(0, end);
    const status = Number(head.split(" ")[1]);
    const length = Number(/content-length:\s*(\d+)/i.exec(head)?.[1] ?? 0);
    const bytes = Buffer.from(this.buffer.slice(end + 4), "latin1");
    if (bytes.length < length) return;
    const body = bytes.subarray(0, length).toString("utf8");
    this.buffer = bytes.subarray(length).toString("latin1");
    const done = this.waiting;
    this.waiting = null;
    done({ status, body });
    if (/connection:\s*close/i.test(head)) this.hangUp();
  }

  private async send(head: string, payload: Buffer) {
    if (this.over) throw new Error("link shut");
    if (this.socket === null) await this.open();
    return await new Promise<Reply>((resolve, reject) => {
      if (this.socket === null) return reject(new Error("link shut"));
      this.waiting = (r) => (r instanceof Error ? reject(r) : resolve(r));
      this.socket.write(Buffer.concat([Buffer.from(head), payload]));
    });
  }
}

/**
 * A download through the proxy that is read slowly, as an engine reads a
 * model's stream or a tool a large file: nothing for `everyMs`, then
 * whatever arrives for `forMs`, over and over. The proxy has to hold what
 * the upstream sends meanwhile, which is what fills its queues.
 */
export class SlowDownload {
  private socket: Socket | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private head = "";
  private stopped = false;
  /** Bytes read, the answer's head among them. */
  received = 0;
  /** The answer's status once its first line has come, 0 until then. */
  status = 0;
  /** The connection ended before this was stopped. */
  cut = false;
  constructor(
    private readonly proxyPort: number,
    private readonly target: string,
    private readonly pace: { everyMs: number; forMs: number },
  ) {}

  get connected() {
    return this.socket !== null;
  }

  async start(path: string) {
    const socket = await Bun.connect({
      hostname: "127.0.0.1",
      port: this.proxyPort,
      socket: {
        data: (_from, chunk) => {
          this.received += chunk.byteLength;
          if (this.status !== 0) return;
          this.head += chunk.toString("latin1");
          if (this.head.includes("\r\n")) {
            this.status = Number(this.head.split(" ")[1]);
          }
        },
        close: () => {
          if (this.socket !== null) this.cut = true;
          this.socket = null;
        },
        error: () => {},
      },
    });
    // Stopped while it was connecting: nothing is asked for.
    if (this.stopped) return void socket.end();
    this.socket = socket;
    socket.write(
      `GET http://${this.target}${path} HTTP/1.1\r\nHost: ${this.target}\r\n\r\n`,
    );
    const read = () => {
      if (this.socket !== socket) return;
      reader(socket).resume();
      setTimeout(() => {
        if (this.socket === socket) reader(socket).pause();
      }, this.pace.forMs);
    };
    read();
    this.timer = setInterval(read, this.pace.everyMs);
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    const socket = this.socket;
    this.socket = null;
    socket?.end();
  }
}
