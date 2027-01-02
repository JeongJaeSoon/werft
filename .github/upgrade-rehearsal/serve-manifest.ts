// Before its tag exists a release has no manifest to download. The one this run
// has is answered for that address alone; every other request goes out.
const wanted =
  "https://github.com/JeongJaeSoon/werft/releases/download/v0.11.0/release-manifest.json";
const out = globalThis.fetch;
globalThis.fetch = Object.assign(
  async (input: string | URL | Request, init?: RequestInit) =>
    String(input instanceof Request ? input.url : input) === wanted
      ? new Response(Bun.file(`${import.meta.dir}/release-manifest.json`))
      : out(input, init),
  out,
) as typeof fetch;
