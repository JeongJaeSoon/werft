/**
 * Both relays with an upstream that fails them, in a process of its own, whose
 * whole output a test can read. Each answer is a line on stdout beside the
 * logger's. `ASKED` is in every address.
 */
import { PermitRelay } from "../conversation/permit-relay.ts";
import { CredentialRelay } from "../credential-relay.ts";

const asked = process.env.ASKED ?? "";
const upstream = Bun.listen({
  hostname: "127.0.0.1",
  port: 0,
  socket: {
    data(socket, chunk) {
      if (new TextDecoder().decode(chunk).includes("/at-once")) {
        socket.terminate();
        return;
      }
      socket.write("HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\npart");
      setTimeout(() => socket.terminate(), 20);
    },
  },
});
const url = `http://127.0.0.1:${upstream.port}`;

async function ask(name: string, address: string, init: RequestInit = {}) {
  const answer = await fetch(`${address}/${asked}?q=${asked}`, init)
    .then(async (response) => {
      await response.text();
      return response.status;
    })
    .catch(() => "cut");
  // A print that follows the answer is this process's too.
  await Bun.sleep(50);
  console.log(JSON.stringify({ name, answer }));
}

const relay = new CredentialRelay(url);
const origin = relay.packagesOriginFor("token");
await ask("package cut", `${origin}/packages/npm`);
await ask("package at once", `${origin}/packages/at-once`);
relay.stop();

const misled = new CredentialRelay(asked);
await ask("no address", `${misled.originFor("token")}/repository`);
misled.stop();

const permits = new PermitRelay(url);
const key = permits.open();
permits.hold(key, "permit");
const call = { method: "POST", headers: { "x-api-key": key }, body: asked };
await ask("call cut", `${permits.url}/v1`, call);
await ask("call at once", `${permits.url}/at-once`, call);
permits.stop();
upstream.stop(true);
