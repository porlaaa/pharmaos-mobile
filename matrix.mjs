import ts from "../frontend/node_modules/typescript/lib/typescript.js";
import { readFileSync, writeFileSync } from "node:fs";
import routes from "./routes.cjs";
async function sourceModule(name) {
  const source = readFileSync(new URL("../frontend/src/" + name, import.meta.url), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
}
const { tabs, pages } = await sourceModule("registry.ts");
const { modules } = await sourceModule("navigation.ts");
const mobileModules = modules.filter(({ path }) => path !== "pos");
if (mobileModules.some(({ path }) => path && !tabs[path]) ||
    Object.keys(tabs).some((path) => !mobileModules.some((m) => m.path === path)))
  throw Error("Web navigation and tab registry are not aligned");
for (const op of ["POST pos/sales", "POST pos/suspend", "POST pos/expire"])
  if (routes.has(op)) throw Error("Retail operation cannot be exposed: " + op);
const rows = [
  "# แท็บและสิทธิ์ตาม Web",
  "",
  "สร้างจาก frontend/src/registry.ts ด้วย npm run matrix ใน mobile รายการนี้แสดงการผูกฟอร์มและ API ในโค้ด ผลทดสอบแยกไว้ใน [รายงาน](MOBILE-PARITY-TH.md) สิทธิ์ของหน้าหลักยังต้องผ่านด้วย เครื่องหมาย — หมายถึงไม่มีฟอร์มเพิ่มทั่วไปในแท็บนั้น ปุ่มตามแถวหรือตามสถานะเอกสารอาจยังมีอยู่",
  "",
  "## โมดูลจาก navigation.ts",
  "",
  "| Route | โมดูล | สิทธิ์หน้าหลัก | จำนวนแท็บ |",
  "|---|---|---|---:|",
  ...mobileModules.map(({ path, label, scope }) => `| /${path} | ${label} | ${scope} | ${tabs[path]?.length ?? 0} |`),
  "",
  `รวม ${mobileModules.length} โมดูล, ${Object.values(tabs).reduce((n, list) => n + list.length, 0)} แท็บ (Dashboard เป็นหน้าเดี่ยว) ไม่รวม Retail POS`,
  "",
  "## แท็บและการผูก API",
  "",
  "| หน้า | แท็บ | สิทธิ์อ่าน | GET | POST จากปุ่มเพิ่ม | สิทธิ์เพิ่ม |",
  "|---|---|---|---|---|---|",
];
for (const [page, list] of Object.entries(tabs)) {
  for (const [label, path, scope, fields, permission, create] of list) {
    const central = [
      "transfers",
      "transfers/losses",
      "reports/overview",
    ].includes(path);
    const post = fields ? create || path : "—";
    if (!routes.has("GET " + path) || (fields && !routes.has("POST " + post)))
      throw Error("Missing operation " + path);
    rows.push(
      "| " +
        [
          pages[page],
          label,
          scope + (central ? " + central" : ""),
          path,
          post,
          fields ? permission || scope : "—",
        ].join(" | ") +
        " |",
    );
  }
}
writeFileSync(
  new URL("../docs/MOBILE-TABS-TH.md", import.meta.url),
  rows.join("\n") + "\n",
);
