// Only this Node test harness accesses the disposable cluster. Metro starts from index.ts.
const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const path = require("node:path");
const { createRequire } = require("node:module");
const webRequire = createRequire(
  path.resolve(__dirname, "../../frontend/package.json"),
);
const { chromium } = webRequire("@playwright/test");
const { symbology } = require("../scanGate.ts");
const { local } = require("../../backend/scripts/local.cjs");
const { buildApp } = require("../../backend/dist/app.js");
const origin = "http://127.0.0.1:35173";
const api = origin + "/api/v1/";
const password = randomBytes(18).toString("hex");
const sku = "MOBILE-01";
const name = "สำลีทดสอบ";
const updated = "สำลีทดสอบ รุ่นใหม่";
const button = (page, name) => page.getByRole("button", { name, exact: true });
const visible = (page, text) =>
  page.getByText(text, { exact: true }).first().waitFor();

async function workflow(browser, owner) {
  const mobile = await browser.newPage({
    viewport: { width: 390, height: 844 },
  });
  mobile.setDefaultTimeout(10000);
  const {
    rows: [{ org_id, id: branch }],
  } = await owner.query("select org_id,id from branches where code=$1", ["B1"]);
  const dist = path.resolve(__dirname, "../dist-test");
  // Serve only Expo's static assets in this page. All REST calls hit the real Vite proxy.
  await mobile.route(origin + "/mobile", (r) =>
    r.fulfill({ path: path.join(dist, "index.html") }),
  );
  await mobile.route(/\/_expo\/static\/js\/web\/index-[a-f0-9]+\.js$/, (r) =>
    r.fulfill({ path: path.join(dist, new URL(r.request().url()).pathname) }),
  );
  const keys = [];
  await mobile.route(api + "products", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    keys.push(route.request().headers()["idempotency-key"]);
    if (keys.length === 1) {
      const response = await route.fetch();
      assert.equal(response.status(), 201);
      return route.abort("failed");
    }
    // Force the actual API to challenge the retry, exercising token rotation.
    if (keys.length === 2) {
      return route.continue({
        headers: {
          ...route.request().headers(),
          authorization: "Bearer expired",
        },
      });
    }
    await route.continue();
  });
  const retail = [];
  mobile.on("request", (r) => {
    if (
      r.method() === "POST" &&
      [api + "pos/sales", api + "pos/suspend"].includes(r.url())
    )
      retail.push(r.url());
  });
  await mobile.goto(origin + "/mobile");
  const fill = (label, value) =>
    mobile.getByLabel(label, { exact: true }).fill(value);
  const value = (label) =>
    mobile.getByLabel(label, { exact: true }).inputValue();
  const assertOnScreen = async (locator) => {
    await locator.waitFor();
    const box = await locator.boundingBox();
    const { height } = mobile.viewportSize();
    assert.ok(box.y >= 0 && box.y + box.height <= height, JSON.stringify(box));
  };
  await fill("รหัสองค์กร", org_id);
  await fill("ชื่อผู้ใช้", "demo-1");
  await fill("รหัสผ่าน", password);
  await button(mobile, "เข้าสู่ระบบ").click();
  await button(mobile, "B1 · สาขาจำลอง 1").click();
  await button(mobile, "+ เพิ่มสินค้า").click();
  await fill("SKU", sku);
  await fill("ชื่อสินค้า", name);
  await fill("หน่วยฐาน", "ห่อ");
  await button(mobile, "ของใช้").click();
  await button(mobile, "บันทึกสินค้า").click();
  await mobile.getByText(/ยังยืนยันผลไม่ได้/).waitFor();
  // The second half of a double tap lands after the form has closed. It must not
  // open the module shortcut that takes the place of the save button.
  const save = button(mobile, "บันทึกสินค้า");
  await save.scrollIntoViewIfNeeded();
  const box = await save.boundingBox();
  const tap = () =>
    mobile.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await tap();
  await save.waitFor({ state: "detached" });
  await tap();
  await visible(mobile, name);
  assert.equal(await mobile.locator("iframe").count(), 0);
  assert.ok(keys[0]);
  assert.deepEqual(keys, [keys[0], keys[0], keys[0]]);
  const stored = async () =>
    (
      await owner.query(
        "select id,name,category_id from products where org_id=$1 and sku=$2",
        [org_id, sku],
      )
    ).rows;
  const rows = await stored();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, name);
  assert.equal(
    (
      await owner.query("select id from product_units where product_id=$1", [
        rows[0].id,
      ])
    ).rowCount,
    1,
  );
  const audit = async (action) =>
    (
      await owner.query(
        "select actor_id from audit_logs where org_id=$1 and entity=$2 and action=$3",
        [org_id, "products", action],
      )
    ).rows;
  assert.equal((await audit("post")).length, 1);
  console.log(
    "PASS Expo create + lost response + token refresh + retry, one PostgreSQL product, unit and audit",
  );
  const web = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  web.setDefaultTimeout(15000);
  await web.goto(origin);
  await web.getByPlaceholder("กรอกชื่อผู้ใช้").fill("demo-1");
  await web.getByPlaceholder("กรอกรหัสผ่าน").fill(password);
  await button(web, "เข้าสู่ระบบ").click();
  await web
    .getByRole("link", { name: "สินค้าและยา", exact: true })
    .first()
    .click();
  await web.getByLabel("ค้นหารายการ").fill(sku);
  await visible(web, name);
  await button(web, "แก้ไข").first().click();
  const modal = web.getByRole("dialog");
  await modal.getByLabel("ชื่อ").fill(updated);
  await button(modal, "ยืนยัน").click();
  await visible(web, updated);
  assert.deepEqual(await stored(), [{ ...rows[0], name: updated }]);
  assert.equal((await audit("patch")).length, 1);
  await button(mobile, "รีเฟรช").click();
  await visible(mobile, updated);
  console.log(
    "PASS Web search + authorized edit, same product ID, Expo refresh",
  );
  await button(mobile, "สแกนสินค้าอัจฉริยะ").click();
  // Earlier scans of the round make the page longer than a small screen.
  for (const barcode of ["DEMO-1", "DEMO-2", "DEMO-3", "4066447835229"]) {
    await fill("กรอกบาร์โค้ด", barcode);
    await button(mobile, "ค้นหาบาร์โค้ด").click();
    await mobile.getByText(barcode + " · ").first().waitFor();
  }
  await visible(mobile, "ไม่พบสินค้า");
  await button(mobile, "ลงทะเบียนสินค้าใหม่").click();
  // Reopened from its last button, the form starts at its title again.
  await mobile.setViewportSize({ width: 320, height: 548 });
  await button(mobile, "ยกเลิก").click();
  await button(mobile, "ลงทะเบียนสินค้าใหม่").click();
  await assertOnScreen(mobile.getByText("ลงทะเบียนสินค้า", { exact: true }));
  await mobile.setViewportSize({ width: 390, height: 844 });
  await fill("ชื่อสินค้า", "Mivolis Narbenpflege");
  await fill("หน่วยฐาน", "tube");
  // Leaving an unsaved registration asks first, and a double tap is no answer.
  await button(mobile, "‹ กลับเมนู").dblclick();
  await assertOnScreen(mobile.getByText(/ยังไม่ได้บันทึกสินค้านี้/));
  await button(mobile, "กรอกต่อ").click();
  assert.equal(await value("ชื่อสินค้า"), "Mivolis Narbenpflege");
  await button(mobile, "ของใช้").click();
  // The form is longer than the screen and the save button is at its end.
  await fill("SKU", sku);
  await mobile.getByRole("switch").last().click();
  await button(mobile, "บันทึกสินค้า").click();
  await assertOnScreen(mobile.getByText(/รหัสสินค้าหรือบาร์โค้ดซ้ำ/));
  await fill("SKU", "4066447835229");
  await fill("แบรนด์", "Mivolis");
  await fill("ขนาดบรรจุ", "30 ml");
  await fill("ประเทศผู้ผลิต", "Germany");
  await mobile.getByRole("switch").last().click();
  // Leaving while the product is being stored would hide the outcome.
  await mobile.route(
    /\/api\/v1\/products\/scan-register/,
    async (route) => {
      assert.ok(await button(mobile, "‹ กลับเมนู").isDisabled());
      await route.continue();
    },
    { times: 1 },
  );
  await button(mobile, "บันทึกสินค้า").click();
  await visible(mobile, "Mivolis Narbenpflege");
  await button(mobile, "‹ กลับเมนู").click();
  await web.getByLabel("ค้นหารายการ").fill("4066447835229");
  // Web catalog searches SKU; scanner registration uses the barcode as the initial SKU.
  await visible(web, "Mivolis Narbenpflege");
  console.log(
    "PASS Smart scanner manual entry, unknown registration and Web consistency",
  );
  // A slow lookup does not keep the user on the scan screen.
  let answerScan;
  const heldScan = new Promise((resolve) => (answerScan = resolve));
  await mobile.route(
    /\/api\/v1\/products\/scan\?/,
    async (route) => {
      await heldScan;
      await route.continue();
    },
    { times: 1 },
  );
  await button(mobile, "สแกนสินค้าอัจฉริยะ").click();
  await fill("กรอกบาร์โค้ด", "DEMO-1");
  await button(mobile, "ค้นหาบาร์โค้ด").click();
  await button(mobile, "‹ กลับเมนู").click();
  await visible(mobile, "ค้นหาสินค้าด่วน");
  answerScan();
  console.log("PASS leaving the scan screen during a slow lookup");
  // The quick list must still match its search field after leaving a screen.
  await fill("ค้นหาชื่อสินค้า สารสำคัญ หรือ SKU", sku);
  await button(mobile, "ค้นหา").click();
  await visible(mobile, updated);
  const errors = [];
  mobile.on("pageerror", (e) => errors.push(e.message.slice(0, 140)));
  const failed = [];
  mobile.on("response", (r) => {
    if (r.url().startsWith(api) && r.status() >= 400)
      failed.push([new URL(r.url()).pathname, r.status()]);
  });
  // Native launcher is generated from the same route metadata as Web.
  assert.equal(
    await mobile.getByRole("button", { name: /^เปิดโมดูล / }).count(),
    11,
  );
  assert.equal(await button(mobile, "เปิดโมดูล ขายหน้าร้าน").count(), 0);
  await button(mobile, "เปิดโมดูล สินค้าและยา").click();
  const frame = mobile.frameLocator("iframe");
  await frame
    .getByRole("heading", { name: "สินค้าและยา", exact: true })
    .waitFor();
  // Manual entry exercises the same bridge and product lookup as camera output.
  await button(frame, "สแกนค้นหา / เพิ่มสินค้า").click();
  await fill("รหัสบาร์โค้ดด้วยตนเอง", "DEMO-1");
  await button(mobile, "ใช้รหัสนี้").click();
  await frame
    .getByRole("dialog")
    .getByText("สินค้าสมมติ 1", { exact: true })
    .first()
    .waitFor();
  await button(frame.getByRole("dialog"), "ปิด").click();
  // Verify direct bridge attempts cannot reach retail writes (including checkout
  // of an unknown sale). Backend remains the authority for actual permissions.
  for (const path of [
    "pos/sales",
    "pos/suspend",
    "pos/checkout",
    "pos/qr",
    "pos/validate",
  ]) {
    const rejected = await frame.locator("body").evaluate(
      (_, path) =>
        new Promise((resolve, reject) => {
          const id = "blocked-" + path;
          const timer = setTimeout(() => reject(Error("bridge timeout")), 5000);
          const receive = (event) => {
            if (event.data?.id !== id) return;
            clearTimeout(timer);
            window.removeEventListener("message", receive);
            resolve(event.data.error);
          };
          window.addEventListener("message", receive);
          parent.postMessage(
            JSON.stringify({
              id,
              action: "api",
              path,
              method: "POST",
              key: "blocked-test-123",
              data: { sale_id: "unknown", wholesale: false },
            }),
            "*",
          );
        }),
      path,
    );
    assert.equal(rejected, "ไม่รองรับรายการนี้บนมือถือ", path);
  }
  console.log(
    "PASS 11 native module shortcuts, manual barcode and retail bridge rejection",
  );
  // Import with explicit validation and archive through the existing Web forms.
  await button(frame, "ตรวจไฟล์").click();
  const importing = frame.getByRole("dialog");
  await importing.locator('input[type="file"]').setInputFiles({
    name: "mobile-import.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify([
        {
          sku: "MOBILE-IMPORT",
          name: "สินค้านำเข้าทดสอบ",
          base_unit: "ชิ้น",
          category_id: rows[0].category_id,
        },
      ]),
    ),
  });
  await button(importing, "ตรวจสอบ").click();
  await visible(importing, "ผ่านการตรวจสอบ");
  await button(importing, "ยืนยันนำเข้า 1 รายการ").click();
  await importing.waitFor({ state: "hidden" });
  await frame.getByLabel("ค้นหารายการ").fill("MOBILE-IMPORT");
  await visible(frame, "สินค้านำเข้าทดสอบ");
  await button(frame, "เก็บถาวร").click();
  await button(frame.getByRole("dialog"), "ยืนยัน").click();
  await frame.getByRole("dialog").waitFor({ state: "hidden" });
  assert.ok(
    (
      await owner.query(
        "select archived_at from products where org_id=$1 and sku=$2",
        [org_id, "MOBILE-IMPORT"],
      )
    ).rows[0].archived_at,
  );
  console.log(
    "PASS mobile product JSON validation, import and non-destructive archival",
  );
  await button(mobile, "‹ กลับเมนูบริหารร้าน · B1").click();
  await mobile.getByText("กำลังค้นหา…").waitFor({ state: "detached" });
  await visible(mobile, updated);
  assert.equal(await mobile.getByText("สินค้าสมมติ 1", { exact: true }).count(), 0);
  console.log("PASS quick list matches its search field after a module visit");
  await button(mobile, "บริหารร้าน · เปิดทุกโมดูล").click();
  await visible(frame, "ภาพรวมร้านยา");
  assert.equal(await frame.locator('a[href^="/pos"]').count(), 0);
  const modules = [
    "wholesale",
    "purchases",
    "sales",
    "inventory",
    "customers",
    "finance",
    "reports",
    "admin",
    "settings",
    "products",
  ];
  let count = 0;
  for (const path of modules) {
    await button(frame, "เมนู").click();
    await frame.locator('nav a[href="/' + path + '"]').click();
    const tabs = frame.locator(".tabs button");
    console.log("Module", path);
    if (path === "sales") {
      await button(frame, "รายละเอียด").first().click();
      await frame.getByRole("link", { name: "เปิดบิลพัก" }).click();
      await button(frame, "ชำระเงินสด · F8").click();
      const pay = frame.getByRole("dialog");
      await pay.getByLabel("รับเงิน").fill("1000");
      await button(pay, "ยืนยันรายการ").click();
      await pay
        .getByText(/ใบเสร็จ/)
        .first()
        .waitFor();
      await button(pay, "ปิด").click();
      assert.equal(
        (
          await owner.query(
            "select id from sales where branch_id=$1 and wholesale_id is not null and status='posted'",
            [branch],
          )
        ).rowCount,
        1,
      );
      console.log("PASS wholesale resume, posted sale and receipt");
    }
    if (path === "purchases") {
      await button(frame, "เพิ่มใบสั่งซื้อ").click();
      const po = frame.getByRole("dialog");
      await po.locator("select").nth(0).selectOption({ index: 1 });
      await po.locator("select").nth(1).selectOption({ label: "W0" });
      await po.locator("select").nth(2).selectOption({ index: 1 });
      await po.getByLabel("จำนวน").fill("10");
      await po.getByLabel("ราคาต่อหน่วย").fill("5");
      await button(po, "ยืนยัน").click();
      await button(frame, "อนุมัติ").first().click();
      await button(po, "ยืนยัน").click();
      await po.waitFor({ state: "hidden" });
      await button(frame, "อนุมัติ").first().waitFor({ state: "hidden" });
      await button(frame, "รายละเอียด").first().click();
      await button(po, "รับสินค้า").first().click();
      await po.getByLabel("เลขล็อต").fill("MOBILE-LOT");
      await po.getByLabel("หมดอายุ").fill("2080-01-01");
      await po.getByLabel("จำนวน").fill("2");
      await button(po, "ยืนยัน").click();
      await po.waitFor({ state: "hidden" });
      assert.equal(
        (
          await owner.query("select id from inventory_batches where lot=$1", [
            "MOBILE-LOT",
          ])
        ).rowCount,
        1,
      );
      console.log("PASS create, approve and partially receive purchase");
    }
    await tabs.first().waitFor();
    for (let i = 0; i < (await tabs.count()); i++) {
      await tabs.nth(i).click();
      assert.ok(
        await tabs.nth(i).evaluate((el) => el.classList.contains("active")),
      );
      await frame.locator("section.panel").first().waitFor();
      await frame
        .getByText("กำลังโหลด…", { exact: true })
        .first()
        .waitFor({ state: "hidden" });
      assert.equal(
        await frame.locator("section.panel [role=alert]").count(),
        0,
        path + " tab " + i,
      );
      count++;
    }
    if (path === "customers") {
      await button(frame, "กลุ่มลูกค้า").click();
      await button(frame, "เพิ่มกลุ่มลูกค้า").click();
      const dialog = frame.getByRole("dialog");
      await dialog.getByLabel("ชื่อ").fill("MOBILE-GROUP");
      await button(dialog, "ยืนยัน").click();
      await dialog.waitFor({ state: "hidden" });
      await visible(frame, "MOBILE-GROUP");
      assert.equal(
        (
          await owner.query(
            "select id from customer_groups where org_id=$1 and name=$2",
            [org_id, "MOBILE-GROUP"],
          )
        ).rowCount,
        1,
      );
      console.log("PASS mobile customer group creation");
    }
    if (path === "finance") {
      await button(frame, "รายรับรายจ่าย").click();
      await button(frame, "เพิ่มรายรับรายจ่าย").click();
      const dialog = frame.getByRole("dialog");
      await dialog.getByLabel("ประเภทรายการ").selectOption("expense");
      await dialog.getByLabel("หมวดรายรับรายจ่าย").fill("MOBILE-EXPENSE");
      await dialog.getByLabel("จำนวนเงิน").fill("12.34");
      await dialog.getByLabel("เหตุผล").fill("Mobile test");
      await button(dialog, "ยืนยัน").click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(
        (
          await owner.query(
            "select amount::text from operating_entries where branch_id=$1 and category=$2",
            [branch, "MOBILE-EXPENSE"],
          )
        ).rows[0].amount,
        "12.34",
      );
      console.log("PASS mobile finance decimal amount and branch-scoped write");
    }
    if (path === "settings") {
      await button(frame, "ตั้งค่าแจ้งเตือน").click();
      await button(frame, "เพิ่มตั้งค่าแจ้งเตือน").click();
      const dialog = frame.getByRole("dialog");
      await dialog.getByLabel("แจ้งเตือนก่อนหมดอายุ (วัน)").fill("45");
      await button(dialog, "ยืนยัน").click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(
        (
          await owner.query(
            "select settings->>'days' days from system_settings where org_id=$1 and setting_key='ui.expiry'",
            [org_id],
          )
        ).rows[0].days,
        "45",
      );
      console.log("PASS mobile system expiry setting");
    }
    if (path === "wholesale") {
      await frame.getByRole("link", { name: "เปิดขายส่ง" }).click();
      await frame.getByLabel("คลังขาย").waitFor();
      assert.equal(await frame.getByLabel("ประเภทการขาย").count(), 0);
      await frame
        .getByLabel("ลูกค้า", { exact: true })
        .selectOption({ index: 1 });
      const field = frame.getByPlaceholder("สแกนบาร์โค้ด แล้วกด Enter");
      await field.fill("DEMO-1");
      await field.press("Enter");
      await button(frame, "พักบิล").click();
      await visible(frame, "พักบิลแล้ว");
      const order = await owner.query(
        "select id from sales where branch_id=$1 and wholesale_id is not null and status='suspended'",
        [branch],
      );
      assert.equal(order.rowCount, 1);
      console.log("PASS wholesale validation and suspended order");
    }
  }
  console.log("Management modules and tabs", modules.length + 1, count, failed);
  assert.equal(count, 85);
  assert.deepEqual(errors, []);
  assert.deepEqual(failed, []);
  await frame.locator(".tabs button").first().click();
  await frame.getByLabel("ค้นหารายการ").fill(sku);
  await visible(frame, updated);
  await button(frame, "แก้ไข").first().click();
  const edit = frame.getByRole("dialog");
  await edit.getByLabel("ชื่อ").fill(name);
  await button(edit, "ยืนยัน").click();
  await visible(frame, name);
  assert.equal((await stored())[0].name, name);
  assert.equal((await audit("patch")).length, 2);
  await frame.getByLabel("สาขา", { exact: true }).selectOption({ index: 1 });
  await visible(frame, "ภาพรวมร้านยา");
  assert.equal(
    await frame.getByLabel("สาขา", { exact: true }).inputValue(),
    (await owner.query("select id from branches where code=$1", ["B2"])).rows[0]
      .id,
  );
  console.log("PASS management PATCH + audit and branch switch");
  await boundaries(owner, org_id, branch, rows[0].category_id);
  await mobile.reload();
  await fill("รหัสองค์กร", org_id);
  await fill("ชื่อผู้ใช้", "limited");
  await fill("รหัสผ่าน", password);
  await button(mobile, "เข้าสู่ระบบ").click();
  await button(mobile, "รีเฟรชสิทธิ์และสาขา").click();
  await visible(mobile, "อัปเดตสิทธิ์และสาขาแล้ว");
  assert.equal(await mobile.getByRole("button", { name: /^B2 ·/ }).count(), 0);
  await button(mobile, "B1 · สาขาจำลอง 1").click();
  assert.equal(
    await mobile.getByRole("button", { name: /^เปิดโมดูล / }).count(),
    3,
  );
  for (const label of ["ภาพรวม", "ประวัติการขาย", "สินค้าและยา"])
    assert.equal(await button(mobile, "เปิดโมดูล " + label).count(), 1);
  await button(mobile, "บริหารร้าน · เปิดทุกโมดูล").click();
  await button(frame, "เมนู").click();
  assert.deepEqual(
    await frame
      .locator("nav a")
      .evaluateAll((as) => as.map((a) => a.getAttribute("href"))),
    ["/", "/sales", "/products"],
  );
  await frame.locator('nav a[href="/products"]').click();
  await frame.locator(".tabs button").first().waitFor();
  assert.equal(await button(frame, "เพิ่มสินค้า").count(), 0);
  assert.equal(
    await frame.locator('select[aria-label="สาขา"] option').count(),
    1,
  );
  assert.deepEqual(retail, []);
  console.log(
    "PASS cashier navigation, branch picker and create action hidden",
  );
  // A restart keeps the organization ID and nothing else.
  await mobile.reload();
  assert.equal(await value("รหัสองค์กร"), org_id);
  assert.equal(await value("ชื่อผู้ใช้"), "");
  await fill("ชื่อผู้ใช้", "demo-1");
  await fill("รหัสผ่าน", password);
  // The rate limiter replies in plain text, which is not a network fault.
  await mobile.route(
    api + "auth/login",
    (route) =>
      route.fulfill({
        status: 429,
        contentType: "text/html",
        body: "Too many requests, please try again later.",
      }),
    { times: 1 },
  );
  await button(mobile, "เข้าสู่ระบบ").click();
  await mobile.getByText(/ใช้งานถี่เกินไป/).waitFor();
  await button(mobile, "เข้าสู่ระบบ").click();
  // Module shortcuts work while the quick list is still loading.
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await mobile.route(
    /\/api\/v1\/products\?/,
    async (route) => {
      await held;
      await route.continue();
    },
    { times: 1 },
  );
  await button(mobile, "B1 · สาขาจำลอง 1").click();
  await button(mobile, "เปิดโมดูล พนักงานและสิทธิ์").click();
  await button(frame, "ผู้ใช้").waitFor();
  release();
  console.log(
    "PASS remembered organization, rate limit message and launcher on a slow network",
  );
  await button(frame, "ผู้ใช้").click();
  await frame.getByLabel("ค้นหารายการ").fill("limited");
  await visible(frame, "limited");
  await button(frame, "ระงับบัญชี").click();
  await button(frame.getByRole("dialog"), "ยืนยัน").click();
  await frame.getByRole("dialog").waitFor({ state: "hidden" });
  assert.ok(
    (
      await owner.query(
        "select archived_at from users where org_id=$1 and subject=$2",
        [org_id, "limited"],
      )
    ).rows[0].archived_at,
  );
  console.log(
    "PASS mobile administrator disables another user without deleting history",
  );
  await frame.getByLabel("สาขา", { exact: true }).selectOption({ index: 1 });
  await mobile.getByRole("button", { name: /บริหารร้าน · B2$/ }).waitFor();
  await button(frame, "ผู้ใช้").waitFor();
  console.log("PASS branch switch keeps the opened module");
  // Signing out on another device ends this session with an explanation.
  await mobile.route(
    /\/api\/v1\/admin\/roles/,
    async (route) => {
      await owner.query(
        "update user_sessions set revoked_at=now() where revoked_at is null",
      );
      await route.continue();
    },
    { times: 1 },
  );
  await button(frame, "บทบาท").click();
  await mobile.getByText(/มีการออกจากระบบทุกเครื่อง/).waitFor();
  assert.equal(await mobile.locator("iframe").count(), 0);
  await fill("รหัสผ่าน", password);
  await button(mobile, "เข้าสู่ระบบ").click();
  await button(mobile, "B1 · สาขาจำลอง 1").click();
  await button(mobile, "สแกนสินค้าอัจฉริยะ").click();
  await fill("กรอกบาร์โค้ด", "DEMO-1");
  await owner.query(
    "update user_sessions set revoked_at=now() where revoked_at is null",
  );
  await button(mobile, "ค้นหาบาร์โค้ด").click();
  await mobile.getByText(/มีการออกจากระบบทุกเครื่อง/).waitFor();
  assert.equal(await button(mobile, "ค้นหาบาร์โค้ด").count(), 0);
  console.log("PASS ended session returns to sign-in with a reason");
  // A successful search clears the message of an earlier failure.
  const alert = mobile.getByRole("alert");
  await fill("รหัสผ่าน", password);
  await button(mobile, "เข้าสู่ระบบ").click();
  await button(mobile, "B1 · สาขาจำลอง 1").click();
  await mobile.route(/\/api\/v1\/categories/, (route) => route.abort(), {
    times: 1,
  });
  await button(mobile, "+ เพิ่มสินค้า").click();
  await alert.waitFor();
  await button(mobile, "ค้นหา").click();
  await alert.waitFor({ state: "detached" });
  // A failed "load more" is reported on screen, next to the button.
  const firstPage = Array.from({ length: 30 }, (_, i) => ({
    id: randomUUID(),
    name: "สินค้า " + i,
    sku: "MORE-" + i,
    base_unit: "ชิ้น",
  }));
  await mobile.route(
    /\/api\/v1\/products\?/,
    (route) =>
      route.request().url().includes("offset=0")
        ? route.fulfill({ json: firstPage })
        : route.abort(),
    { times: 2 },
  );
  await button(mobile, "ค้นหา").click();
  await button(mobile, "โหลดเพิ่ม").click();
  await assertOnScreen(alert);
  console.log("PASS search failures are shown where the user tapped");
  // A reply that outlives the management screen cannot end the next session.
  let answer;
  const late = new Promise((resolve) => (answer = resolve));
  await button(mobile, "เปิดโมดูล พนักงานและสิทธิ์").click();
  await button(frame, "ผู้ใช้").waitFor();
  await mobile.route(
    /\/api\/v1\/admin\/roles/,
    async (route) => {
      await late;
      await route.continue();
    },
    { times: 1 },
  );
  await button(frame, "บทบาท").click();
  await mobile.getByRole("button", { name: /กลับเมนูบริหารร้าน/ }).click();
  await button(mobile, "ออกทุกเครื่อง").click();
  await fill("ชื่อผู้ใช้", "demo-1");
  await fill("รหัสผ่าน", password);
  await button(mobile, "เข้าสู่ระบบ").click();
  const branches = mobile.getByText("เลือกสาขา", { exact: true });
  await branches.waitFor();
  const refused = mobile.waitForResponse(/\/api\/v1\/auth\/refresh/);
  answer();
  await refused;
  await mobile.waitForTimeout(300);
  assert.ok(await branches.isVisible());
  assert.equal(await alert.count(), 0);
  console.log("PASS late reply of an old session keeps the new session");
}

async function boundaries(owner, org_id, branch, category_id) {
  const login = async (subject, org = org_id) =>
    fetch(api + "auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject, password, org_id: org }),
    });
  const call = (token, branchId, route, data) =>
    fetch(api + route, {
      method: data ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        "X-Branch-Id": branchId,
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify(data),
    });
  const { access_token: admin } = await (await login("demo-1")).json();
  const {
    rows: [{ id: role_id }],
  } = await owner.query("select id from roles where code=$1", ["cashier"]);
  assert.equal(
    (
      await call(admin, branch, "admin/users", {
        subject: "limited",
        password,
        role_id,
        staff_no: "E99",
        name: "Limited",
        branch_id: branch,
      })
    ).status,
    201,
  );
  const { access_token: limited } = await (await login("limited")).json();
  const {
    rows: [{ id: other }],
  } = await owner.query("select id from branches where code=$1", ["B2"]);
  assert.equal((await call(limited, branch, "products")).status, 200);
  // A UPC-A label as iOS reports it: 12 digits with the EAN-13 type.
  const scan = (type) =>
    call(limited, branch, "products/scan?barcode=012345678905&type=" + type);
  assert.equal((await scan("ean13")).status, 400);
  assert.equal((await scan(symbology("012345678905", "ean13"))).status, 200);
  for (const path of [
    "admin/users",
    "admin/audit_logs",
    "finance/entries",
    "purchases",
    "wholesale/orders",
    "customers",
    "reports/valuation",
    "batches",
  ]) {
    assert.equal((await call(limited, branch, path)).status, 403, path);
  }
  assert.equal((await call(limited, other, "products")).status, 403);
  const draft = { sku: "DENIED", name, base_unit: "ห่อ", category_id };
  assert.equal((await call(limited, branch, "products", draft)).status, 403);
  assert.equal(
    (await call(admin, branch, "products", { ...draft, org_id: randomUUID() }))
      .status,
    400,
  );
  const foreign = randomUUID();
  const category = randomUUID();
  await owner.query(
    "insert into organizations(id,code,name) values ($1,$2,$3)",
    [foreign, "OTHER", "Other"],
  );
  await owner.query(
    "insert into product_categories(id,org_id,name) values ($1,$2,$3)",
    [category, foreign, "Other"],
  );
  await owner.query(
    "insert into products(org_id,category_id,sku,name,base_unit) values ($1,$2,$3,$4,$5)",
    [foreign, category, sku, "Private", "box"],
  );
  const result = await call(admin, branch, "products?q=" + sku);
  assert.equal(result.status, 200);
  assert.deepEqual(
    (await result.json()).map((p) => p.name),
    [name],
  );
  assert.equal((await login("demo-1", foreign)).status, 401);
  assert.equal(
    (await owner.query("select id from products where sku=$1", [draft.sku]))
      .rowCount,
    0,
  );
  console.log(
    "PASS restricted branch, catalog role, wrong organization login and tenant override denied",
  );
}
async function main() {
  process.env.NODE_ENV = "test";
  process.env.VITE_API_BASE = "/api/v1";
  process.env.VITE_ORG_ID = "d5a45a65-8cfb-19b8-1e40-814d7418b1a6";
  const { createServer } =
    await import("../../frontend/node_modules/vite/dist/node/index.js");
  const env = await local(password);
  let app, vite, browser;
  try {
    ({ app } = await buildApp(env.db));
    await app.listen(0, "127.0.0.1");
    const root = path.resolve(__dirname, "../../frontend");
    vite = await createServer({
      root,
      configFile: path.join(root, "vite.config.ts"),
      server: {
        host: "127.0.0.1",
        port: 35173,
        strictPort: true,
        proxy: {
          "/api": "http://127.0.0.1:" + app.getHttpServer().address().port,
        },
      },
    });
    await vite.listen();
    browser = await chromium.launch();
    await workflow(browser, env.owner);
  } finally {
    try {
      await browser?.close();
      await vite?.close();
      await app?.close();
    } finally {
      await env.close();
    }
  }
}
main().catch((error) => {
  console.error(error.message.replaceAll(password, "[redacted]"));
  process.exitCode = 1;
});
