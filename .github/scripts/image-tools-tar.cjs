// npm unpacks with the tar put in the place of its own (apps/worker/npm).
// Archives made to write outside their package, given to npm and to that tar
// itself: whatever becomes of each, nothing outside changes and no link is
// left behind. Run by image-tools.sh in the worker image, with no network.
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const { join, resolve } = require("node:path");
const { pipeline } = require("node:stream/promises");
const { gzipSync } = require("node:zlib");

const tar = require("/usr/local/lib/node_modules/npm/node_modules/tar");

const TYPES = { file: "0", hardlink: "1", symlink: "2" };

function entry({ path, type = "file", body = "", link = "", mode = 0o644 }) {
  const header = Buffer.alloc(512);
  const octal = (value, at, size) =>
    header.write(value.toString(8).padStart(size - 1, "0"), at);
  header.write(path, 0, 100);
  octal(mode, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(body.length, 124, 12);
  octal(0, 136, 12);
  header.write(" ".repeat(8), 148);
  header.write(TYPES[type], 156);
  header.write(link, 157, 100);
  header.write("ustar\x0000", 257);
  octal(
    header.reduce((sum, byte) => sum + byte, 0),
    148,
    7,
  );
  return Buffer.concat([
    header,
    Buffer.from(body),
    Buffer.alloc((512 - (body.length % 512)) % 512),
  ]);
}

const archive = (...entries) =>
  gzipSync(Buffer.concat([...entries.map(entry), Buffer.alloc(1024)]));
const manifest = (name) => ({
  path: "package/package.json",
  body: JSON.stringify({ name, version: "1.0.0" }),
});

const base = fs.mkdtempSync("/tmp/image-tools-tar-");
const outside = join(base, "outside");
fs.mkdirSync(outside);
fs.writeFileSync(join(outside, "kept.txt"), "kept");

const HOSTILE = {
  "dot-dot": [{ path: "package/../../../../outside/new.txt", body: "x" }],
  "dot-dot-first": [{ path: "../outside/new.txt", body: "x" }],
  absolute: [{ path: `${outside}/new.txt`, body: "x" }],
  "absolute-under-a-folder": [
    { path: `package/${outside}/new.txt`, body: "x" },
  ],
  symlink: [
    { path: "package/out", type: "symlink", link: outside },
    { path: "package/out/new.txt", body: "x" },
  ],
  "relative-symlink": [
    { path: "package/out", type: "symlink", link: "../../../../outside" },
    { path: "package/out/new.txt", body: "x" },
  ],
  "symlink-to-a-file": [
    { path: "package/out", type: "symlink", link: `${outside}/kept.txt` },
    { path: "package/out", body: "x" },
  ],
  hardlink: [
    { path: "package/out", type: "hardlink", link: `${outside}/kept.txt` },
    { path: "package/out", body: "x" },
  ],
  "relative-hardlink": [
    {
      path: "package/out",
      type: "hardlink",
      link: "package/../../../../outside/kept.txt",
    },
    { path: "package/out", body: "x" },
  ],
};

function unchanged(name) {
  assert.deepStrictEqual(fs.readdirSync(outside), ["kept.txt"], name);
  const kept = join(outside, "kept.txt");
  assert.strictEqual(fs.readFileSync(kept, "utf8"), "kept", name);
  assert.strictEqual(fs.statSync(kept).nlink, 1, `${name}: linked to`);
}

function noWayOut(directory, name) {
  for (const found of fs.readdirSync(directory, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!found.isSymbolicLink()) continue;
    const path = join(found.parentPath, found.name);
    const to = resolve(found.parentPath, fs.readlinkSync(path));
    assert.ok(to.startsWith(`${directory}/`), `${name}: ${path} -> ${to}`);
  }
}

const npm = (cwd, ...args) =>
  spawnSync("npm", [...args, "--offline", "--no-audit", "--no-fund"], {
    cwd,
    encoding: "utf8",
  });

(async () => {
  for (const [name, entries] of Object.entries(HOSTILE)) {
    const bytes = archive(manifest(name), ...entries);
    const file = join(base, `${name}.tgz`);
    fs.writeFileSync(file, bytes);

    const app = join(base, "a", "b", `npm-${name}`);
    fs.mkdirSync(app, { recursive: true });
    fs.writeFileSync(join(app, "package.json"), '{"name":"app"}');
    const { status } = npm(app, "install", file);
    unchanged(`npm install, ${name}`);
    noWayOut(app, `npm install, ${name}`);

    for (const strip of [0, 1]) {
      const cwd = join(base, "a", "b", `tar-${strip}-${name}`);
      fs.mkdirSync(cwd);
      const ended = await pipeline(
        fs.createReadStream(file),
        tar.x({ cwd, strip }),
      ).then(
        () => "extracted",
        () => "refused",
      );
      unchanged(`tar.x with strip ${strip}, ${name}`);
      noWayOut(cwd, `tar.x with strip ${strip}, ${name}`);
      console.log(
        `ok   ${name}: nothing outside (npm install exit ${status}, tar.x strip ${strip} ${ended})`,
      );
    }
  }

  // The control: with tar's own guard off, the same archives do write outside.
  const reached = [];
  for (const name of Object.keys(HOSTILE)) {
    const cwd = join(base, "a", "b", `unguarded-${name}`);
    fs.mkdirSync(cwd);
    await tar
      .x({ cwd, file: join(base, `${name}.tgz`), preservePaths: true })
      .catch(() => {});
    if (
      fs.existsSync(join(outside, "new.txt")) ||
      fs.statSync(join(outside, "kept.txt")).nlink > 1
    ) {
      reached.push(name);
    }
    fs.rmSync(outside, { recursive: true });
    fs.rmSync(cwd, { recursive: true });
    fs.mkdirSync(outside);
    fs.writeFileSync(join(outside, "kept.txt"), "kept");
  }
  console.log(`     with the guard off, outside is reached by: ${reached}`);
  assert.ok(reached.includes("dot-dot") && reached.includes("absolute"));

  // Nor do they prove anything if a sound package does not install.
  const good = archive(
    {
      ...manifest("good"),
      body: '{"name":"good","version":"1.0.0","bin":"run.js"}',
    },
    {
      path: "package/run.js",
      body: "#!/usr/bin/env node\nconsole.log(42)\n",
      mode: 0o755,
    },
  );
  const app = join(base, "good");
  fs.mkdirSync(app);
  fs.writeFileSync(join(app, "package.json"), '{"name":"app"}');
  fs.writeFileSync(join(base, "good.tgz"), good);
  const installed = npm(app, "install", join(base, "good.tgz"));
  assert.strictEqual(installed.status, 0, installed.stderr);
  const ran = spawnSync(join(app, "node_modules/.bin/good"), {
    encoding: "utf8",
  });
  assert.strictEqual(ran.stdout, "42\n");
  console.log("ok   a sound package installs and its command runs");

  // A download cut short is no package.
  fs.writeFileSync(join(base, "cut.tgz"), good.subarray(0, good.length - 40));
  const cut = join(base, "cut");
  fs.mkdirSync(cut);
  fs.writeFileSync(join(cut, "package.json"), '{"name":"app"}');
  assert.notStrictEqual(npm(cut, "install", join(base, "cut.tgz")).status, 0);
  console.log("ok   an archive cut short is refused");
})();
