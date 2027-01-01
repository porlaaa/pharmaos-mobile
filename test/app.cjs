// Disposable database, API and exported app for tests that work the way a person
// does on a phone. shared.cjs is older and starts its own copy of these.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { randomBytes, randomUUID } = require("node:crypto");
const { createRequire } = require("node:module");
const { local } = require("../../backend/scripts/local.cjs");
const { buildApp } = require("../../backend/dist/app.js");
const playwright = createRequire(
  path.resolve(__dirname, "../../frontend/package.json"),
)("@playwright/test");

const PORT = 35173; // Built into the exported app, see export.cjs.
const DIST = path.resolve(__dirname, "../dist-test");
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-/;
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
/** The text names everything in the list, and shows no ids. */
function includesAll(text, parts) {
  for (const part of parts) assert.ok(text.includes(part), part + " missing in: " + text);
  assert.doesNotMatch(text, UUID);
}
/** Two taps on the same spot, as fast as a nervous thumb. */
async function doubleTap(page, target) {
  await target.tap({ trial: true }); // Waits until it has stopped moving.
  const { x, y, width, height } = await target.boundingBox();
  for (let taps = 0; taps < 2; taps++) await page.touchscreen.tap(x + width / 2, y + height / 2);
}

/** Types a barcode into the scan sheet of the app. */
async function enterBarcode(page, code) {
  await button(page, "เปิดกล้องสแกนบาร์โค้ด").waitFor();
  // Only in a browser the new sheet takes the focus for itself a moment later.
  await page.waitForTimeout(400);
  await page.getByLabel("รหัสบาร์โค้ดด้วยตนเอง").fill(code);
  await button(page, "ใช้รหัสนี้").tap();
}
/** Collects the requests to one path. The first answer gets lost on the way. */
async function loseFirstAnswer(page, path) {
  const sent = [];
  await page.route("**/api/v1/" + path, async (route) => {
    sent.push(route.request().headers()["idempotency-key"]);
    if (sent.length > 1) return route.continue();
    await route.fetch();
    await route.abort("failed");
  });
  return sent;
}

/** Holds back the requests to one address until the returned function is called. */
async function hold(page, url) {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route(url, async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

// The API takes 240 requests a minute from one address, and all phones share it.
const limit = { remaining: Infinity, reset: 0 };
/** Waits for the next minute when the API could refuse one of so many requests. */
async function quota(requests) {
  if (limit.remaining < requests)
    await new Promise((resolve) => setTimeout(resolve, limit.reset * 1000 - Date.now() + 500));
}

function serve(apiPort) {
  return http.createServer((req, res) => {
    const { pathname } = new URL(req.url, "http://127.0.0.1");
    if (pathname.startsWith("/api/")) {
      const { method, headers, url } = req;
      const call = http.request({ host: "127.0.0.1", port: apiPort, path: url, method, headers }, (reply) => {
        // Signing in has a limit of its own.
        if (!pathname.startsWith("/api/v1/auth/")) {
          limit.remaining = Number(reply.headers["x-ratelimit-remaining"]);
          limit.reset = Number(reply.headers["x-ratelimit-reset"]);
        }
        res.writeHead(reply.statusCode, reply.headers);
        reply.pipe(res);
      });
      call.on("error", () => res.destroy());
      return void req.pipe(call);
    }
    const file = path.join(DIST, pathname === "/mobile" ? "index.html" : path.normalize(pathname));
    if (!file.startsWith(DIST) || !fs.existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": file.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8" });
    fs.createReadStream(file).pipe(res);
  });
}

// PHARMA_BROWSER=webkit runs the same steps on the engine that iPhones use.
async function start() {
  process.env.NODE_ENV = "test";
  const password = randomBytes(18).toString("hex");
  const env = await local(password);
  let app, server, browser;
  async function close() {
    await browser?.close();
    server?.close();
    server?.closeAllConnections();
    await app?.close();
    await env.close();
  }
  try {
    ({ app } = await buildApp(env.db));
    await app.listen(0, "127.0.0.1");
    server = serve(app.getHttpServer().address().port);
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(PORT, "127.0.0.1", resolve);
    });
    browser = await playwright[process.env.PHARMA_BROWSER || "chromium"].launch();
  } catch (error) {
    await close();
    throw error;
  }
  const origin = "http://127.0.0.1:" + PORT;
  const rows = async (sql, ...values) => (await env.owner.query(sql, values)).rows;
  const [{ id: org_id }] = await rows("select id from organizations where code='DEMO'");

  /** Calls the API directly. Only for preparing accounts and records. */
  async function api(route, body, { token, branch } = {}) {
    const response = await fetch(origin + "/api/v1/" + route, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(token && {
          Authorization: "Bearer " + token,
          "X-Branch-Id": branch,
          "Idempotency-Key": randomUUID(),
        }),
      },
      body: body && JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw Error(route + " " + response.status + " " + data.error);
    return data;
  }
  const signIn = async (subject) =>
    (await api("auth/login", { org_id, subject, password })).access_token;

  /** Signs in on a new phone and opens a module of one workspace. */
  async function phone(
    subject, module, { width = 390, height = 763, clock = false, workspace = "ศูนย์กลางกระจายสินค้า" } = {},
  ) {
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: true,
      isMobile: true,
    });
    // Desktop WebKit cannot ask for camera permission.
    await context.addInitScript(() => {
      const query = navigator.permissions?.query?.bind(navigator.permissions);
      if (query)
        navigator.permissions.query = async (wanted) => {
          if (wanted?.name === "camera") throw new TypeError("not supported");
          return query(wanted);
        };
    });
    const page = await context.newPage();
    if (clock) await page.clock.install();
    page.setDefaultTimeout(10000);
    const problems = [];
    page.on("pageerror", (error) => problems.push(error.message.slice(0, 140)));
    page.on("response", (response) => {
      if (response.status() >= 400)
        problems.push(response.status() + " " + new URL(response.url()).pathname);
    });
    await page.goto(origin + "/mobile");
    await page.getByLabel("รหัสองค์กร", { exact: true }).fill(org_id);
    await page.getByLabel("ชื่อผู้ใช้", { exact: true }).fill(subject);
    await page.getByLabel("รหัสผ่าน", { exact: true }).fill(password);
    await button(page, "เข้าสู่ระบบ").tap();
    await button(page, "B1 · สาขาจำลอง 1").tap();
    await button(page, workspace).tap();
    await button(page, "เปิดโมดูล " + module).tap();
    const frame = page.frameLocator("iframe");
    await frame.getByRole("heading", { name: module, exact: true }).waitFor();
    return { page, frame, problems, close: () => context.close() };
  }
  return { rows, api, signIn, phone, password, close };
}
module.exports = { start, button, doubleTap, enterBarcode, hold, includesAll, loseFirstAnswer, quota, UUID };
