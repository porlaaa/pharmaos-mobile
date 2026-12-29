import { build } from "../frontend/node_modules/vite/dist/node/index.js";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import ts from "../frontend/node_modules/typescript/lib/typescript.js";
import routes from "./routes.cjs";
const root = fileURLToPath(new URL("../frontend/", import.meta.url));
const source = readFileSync(new URL("../frontend/src/navigation.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { modules, workspaces, groups } = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
const result = await build({
  root,
  mode: "mobile",
  envFile: false,
  publicDir: false,
  plugins: [
    {
      name: "expo-single-file",
      enforce: "post",
      configResolved(config) {
        delete config.build.rollupOptions.output.manualChunks;
      },
    },
  ],
  define: {
    "import.meta.env.VITE_API_BASE": '"/api/v1"',
    "import.meta.env.VITE_ORG_ID": '""',
  },
  build: {
    write: false,
    assetsInlineLimit: Infinity,
    cssCodeSplit: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
const chunks = result.output.filter((x) => x.type === "chunk");
const css = result.output.find((x) => x.fileName.endsWith(".css"));
if (chunks.length !== 1 || !css)
  throw Error("Expected a self-contained management bundle");
const style =
  css.source + readFileSync(new URL("./touch.css", import.meta.url), "utf8");
// Phone-only behaviour, next to the phone-only styles above.
const touch = ts.transpileModule(readFileSync(new URL("./touch.ts", import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2020 },
}).outputText;
const html =
  '<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:; font-src data:; base-uri \'none\'; form-action \'none\'"><style>' +
  style +
  '</style></head><body><div id="root"></div><script>' +
  touch +
  "</script><script>" +
  chunks[0].code.replace(/<\/script/gi, "<\\/script") +
  "</script></body></html>";
writeFileSync(
  new URL("./management.json", import.meta.url),
  JSON.stringify({ html, routes: [...routes], modules: modules.filter((m) => m.path !== "pos"), workspaces, groups }),
);
