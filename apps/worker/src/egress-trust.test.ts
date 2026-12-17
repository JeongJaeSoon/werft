import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, createServer, type Server } from "node:tls";
import { writeEgressTrust } from "./egress-trust.ts";

type Minted = { cert: string; key: string };

let directory: string;
let publicSite: Minted;
let inspectedSite: Minted;
let systemRoots: string;
const servers: Server[] = [];

/** A throwaway self-signed certificate for `name`, a trust anchor of its own. */
async function mint(name: string): Promise<Minted> {
  const keyPath = join(directory, `${name}.key`);
  const certPath = join(directory, `${name}.crt`);
  const generate = Bun.spawn(
    [
      "openssl",
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-days",
      "1",
      "-subj",
      `/CN=${name}`,
      "-addext",
      `subjectAltName=DNS:${name}`,
      "-keyout",
      keyPath,
      "-out",
      certPath,
    ],
    { stderr: "pipe", stdout: "ignore" },
  );
  if ((await generate.exited) !== 0) {
    throw new Error(
      `openssl could not mint a test certificate:\n${await new Response(generate.stderr).text()}`,
    );
  }
  return {
    cert: await Bun.file(certPath).text(),
    key: await Bun.file(keyPath).text(),
  };
}

const fingerprintOf = (pem: string) =>
  new X509Certificate(pem).fingerprint256.replaceAll(":", "").toLowerCase();

async function serve(site: Minted): Promise<number> {
  const server = createServer({ cert: site.cert, key: site.key }, (socket) =>
    socket.end("ok"),
  );
  servers.push(server);
  await new Promise<void>((listening) =>
    server.listen(0, "127.0.0.1", listening),
  );
  return (server.address() as AddressInfo).port;
}

/** Whether a client trusting only `bundle` verifies the site at `port`. */
function verifies(port: number, name: string, bundle: string) {
  return new Promise<boolean>((settle) => {
    const socket = connect(
      { host: "127.0.0.1", port, servername: name, ca: bundle },
      () => {
        socket.destroy();
        settle(true);
      },
    );
    socket.on("error", () => settle(false));
  });
}

const claimOf = (pem: string) => ({
  attempt_id: "att_test",
  egress_trust: {
    certificates: [{ fingerprint: fingerprintOf(pem), pem }],
  },
});

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "egress-trust-"));
  publicSite = await mint("public.test");
  inspectedSite = await mint("inspected.test");
  // The image's system roots, standing in for a public CA's.
  systemRoots = join(directory, "system-roots.crt");
  await writeFile(systemRoots, publicSite.cert);
});

afterAll(async () => {
  for (const server of servers) server.close();
  await rm(directory, { recursive: true, force: true });
});

describe("writeEgressTrust", () => {
  test("writes the authorities alone, and the system roots then the authorities, under home", async () => {
    const home = await mkdtemp(join(directory, "home-"));
    const files = await writeEgressTrust(
      home,
      claimOf(inspectedSite.cert),
      () => {},
      systemRoots,
    );
    expect(files).toEqual({
      authorities: join(home, ".werft", "egress-trust", "authorities.pem"),
      bundle: join(home, ".werft", "egress-trust", "bundle.pem"),
    });
    expect(await readFile(files?.authorities ?? "", "utf8")).toBe(
      inspectedSite.cert,
    );
    expect(await readFile(files?.bundle ?? "", "utf8")).toBe(
      publicSite.cert + inspectedSite.cert,
    );
  });

  test("[보안] a site reached through a plain tunnel still verifies against the bundle, and an inspected one against both files", async () => {
    const home = await mkdtemp(join(directory, "home-"));
    const files = await writeEgressTrust(
      home,
      claimOf(inspectedSite.cert),
      () => {},
      systemRoots,
    );
    if (files === undefined) throw new Error("nothing written");
    const bundle = await readFile(files.bundle, "utf8");
    const authorities = await readFile(files.authorities, "utf8");
    const publicPort = await serve(publicSite);
    const inspectedPort = await serve(inspectedSite);
    expect(await verifies(publicPort, "public.test", bundle)).toBe(true);
    expect(await verifies(inspectedPort, "inspected.test", bundle)).toBe(true);
    expect(await verifies(inspectedPort, "inspected.test", authorities)).toBe(
      true,
    );
    // The authorities' file adds to a runtime's roots; it holds none itself.
    expect(await verifies(publicPort, "public.test", authorities)).toBe(false);
  });

  test("a claim that hands none writes nothing and starts the engine without", async () => {
    const home = await mkdtemp(join(directory, "home-"));
    expect(
      await writeEgressTrust(home, { attempt_id: "att_test" }, () => {}),
    ).toBeUndefined();
    expect(await Bun.file(join(home, ".werft")).exists()).toBe(false);
  });

  test("files that cannot be written leave the engine without them, told by attempt", async () => {
    const blocked = join(directory, "not-a-folder");
    await writeFile(blocked, "");
    const warned: Array<[string, Record<string, unknown>]> = [];
    expect(
      await writeEgressTrust(
        blocked,
        claimOf(inspectedSite.cert),
        (message, fields) => warned.push([message, fields]),
        systemRoots,
      ),
    ).toBeUndefined();
    expect(
      warned.map(([message, fields]) => [message, fields.attempt_id]),
    ).toEqual([["worker.egress_trust.unwritten", "att_test"]]);
  });

  test("with no system bundle the runtime's own roots stand in", async () => {
    const home = await mkdtemp(join(directory, "home-"));
    const files = await writeEgressTrust(
      home,
      claimOf(inspectedSite.cert),
      () => {},
      join(directory, "no-such-bundle.crt"),
    );
    const bundle = await readFile(files?.bundle ?? "", "utf8");
    expect(bundle.endsWith(inspectedSite.cert)).toBe(true);
    expect(bundle.split("-----BEGIN CERTIFICATE-----").length).toBeGreaterThan(
      10,
    );
  });
});
