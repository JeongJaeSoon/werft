import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { schemaDescriptions } from "./scripts/schema-descriptions.ts";

const apiTarget = process.env.VITE_API_TARGET ?? "http://127.0.0.1:3000";

/**
 * build.license lists only the JS packages in the bundle; the self-hosted
 * fonts are CSS assets, so their OFL texts ship beside it under licenses/.
 */
function fontLicenses(): Plugin {
  const fonts = new URL(
    "../../packages/ui/src/foundations/fonts/",
    import.meta.url,
  );
  return {
    name: "font-licenses",
    apply: "build",
    generateBundle() {
      for (const font of ["geist", "pretendard"]) {
        this.emitFile({
          type: "asset",
          fileName: `licenses/${font}-LICENSE.txt`,
          source: readFileSync(new URL(`${font}/LICENSE.txt`, fonts)),
        });
      }
    },
  };
}

/**
 * A `.gz` beside each script and stylesheet, which control-host sends to a
 * browser that takes gzip (apps/control-host/src/api/web-dist.ts).
 */
function gzipCopies(): Plugin {
  return {
    name: "gzip-copies",
    apply: "build",
    writeBundle({ dir = "" }, bundle) {
      for (const name of Object.keys(bundle)) {
        if (!/\.(js|css)$/.test(name)) continue;
        const file = resolve(dir, name);
        writeFileSync(`${file}.gz`, gzipSync(readFileSync(file), { level: 9 }));
      }
    },
  };
}

/**
 * Names the build in its page, for an open page to tell that the server has a
 * later one (src/new-version.ts). The page names its scripts and styles by
 * content hash, so its digest changes with any of them.
 */
function buildName(): Plugin {
  return {
    name: "build-name",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler: (html) => [
        {
          tag: "meta",
          attrs: {
            // WEB_BUILD_META_NAME of the contracts, which control-host reads.
            name: "werft-build",
            content: `${Date.now()}-${createHash("sha256").update(html).digest("hex").slice(0, 16)}`,
          },
        },
      ],
    },
  };
}

/**
 * `--mode demo`: the read-only demo (src/demo/main.tsx) that answers from
 * fixtures, for the dev server only. DEMO_FIXTURES points it at a fixture
 * file, else the placeholder in src/demo/fixtures.json.
 */
function demoEntry(): Plugin {
  const fixtures = process.env.DEMO_FIXTURES;
  return {
    name: "demo-entry",
    // Ahead of Vite's own resolver, which would find the placeholder.
    enforce: "pre",
    resolveId: (source, importer) =>
      fixtures &&
      source === "./fixtures.json" &&
      importer?.endsWith("/src/demo/main.tsx")
        ? resolve(fixtures)
        : null,
    // "pre": the build reads its entry from the transformed page.
    transformIndexHtml: {
      order: "pre",
      handler: (html) =>
        html.replace('src="/src/main.tsx"', 'src="/src/demo/main.tsx"'),
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    schemaDescriptions(),
    react(),
    tailwindcss(),
    fontLicenses(),
    gzipCopies(),
    buildName(),
    ...(mode === "demo" ? [demoEntry()] : []),
  ],
  // packages/ui resolves through a workspace symlink; without this a second
  // React or query-core copy breaks hooks and the query cache at runtime.
  resolve: {
    dedupe: [
      "react",
      "react-dom",
      "@tanstack/react-query",
      "@tanstack/query-core",
    ],
  },
  build: {
    emptyOutDir: true,
    license: { fileName: "THIRD_PARTY_NOTICES.md" },
  },
  // The favicons index.html links.
  publicDir: "../../assets/branding/favicon",
  server: {
    proxy: { "/v1": { target: apiTarget, changeOrigin: false } },
    // As control-host serves index.html: an OAuth callback opens with the
    // code in its address. A meta tag would come after the client script
    // Vite prepends to <head>, so the policy rides on the response.
    headers: { "Referrer-Policy": "no-referrer" },
    // chokidar keeps FSEvents on even when CHOKIDAR_USEPOLLING asks for
    // polling, so on a Mac where FSEvents delivers nothing no edit is seen.
    ...(/^(1|true)$/i.test(process.env.CHOKIDAR_USEPOLLING ?? "") && {
      watch: { useFsEvents: false },
    }),
  },
}));
