// Requests, orders and approvals on a phone, each done by the account whose job
// it is. Nobody here is an administrator, because that hides missing permissions.
const assert = require("node:assert/strict");
const Decimal = require("../../backend/node_modules/decimal.js");
const { baht, lineTotal, plain } = require("../names.ts");
const { start, button, doubleTap, hold, includesAll, UUID } = require("./app.cjs");

// Long enough to push the pack out of a closed select on a phone.
const DRUG = "พาราเซตามอล 500 มิลลิกรัม ชนิดเม็ดเคลือบฟิล์ม (ยาสามัญประจำบ้าน)";
const PACK = "กล่อง 10 แผง (100 หน่วยฐาน)";
const MODULE = "จัดซื้อ";

function amounts() {
  // The review has to show the amount that the server will store.
  for (let i = 0; i < 2000; i++) {
    const quantity = (Math.random() * 10 ** (i % 5)).toFixed(i % 7);
    const price = (Math.random() * 10 ** (i % 6)).toFixed(i % 3);
    const server = new Decimal(quantity).times(price).toDP(2).times(100).toFixed(0);
    assert.equal(lineTotal(quantity, price).toString(), server, quantity + " × " + price);
  }
  assert.equal(lineTotal("0.5", "0.01"), 1n);
  assert.equal(plain("1000.500000"), "1,000.5");
  assert.equal(plain("100"), "100");
  assert.equal(baht(5n), "฿0.05");
  assert.equal(baht(130005n), "฿1,300.05");
  console.log("PASS review amounts round like the server");
}

async function prepare(app) {
  const [{ id: branch }] = await app.rows("select id from branches where code='B1'");
  const admin = { token: await app.signIn("demo-1"), branch };
  const scopes = Object.fromEntries(
    (await app.rows("select code,id from permissions")).map((r) => [r.code, r.id]),
  );
  for (const [subject, staff_no, name, permissions] of [
    ["requester", "E61", "สมหญิง ผู้ขอซื้อ", ["read", "purchase", "inventory", "central", "catalog"]],
    ["approver", "E62", "สมชาย ผู้อนุมัติ", ["read", "purchase", "approve", "inventory", "central", "finance"]],
    ["buyer", "E63", "สมศรี ผู้ซื้อ", ["read", "purchase"]],
  ]) {
    const { id: role_id } = await app.api("admin/roles", { code: subject }, admin);
    for (const scope of permissions)
      await app.api("admin/grant", { role_id, permission_id: scopes[scope] }, admin);
    const account = { subject, password: app.password, role_id, staff_no, name, branch_id: branch };
    await app.api("admin/users", account, admin);
  }
  const [{ id: category_id }] = await app.rows("select id from product_categories limit 1");
  for (const [sku, name, unit, factor] of [
    // Listed first, and 500 is its pack size. A search for 500 means the strength.
    ["LONG-0", "พาราเซตามอล 325 มิลลิกรัม", "กล่อง 50 แผง", "500"],
    ["LONG-1", DRUG, "กล่อง 10 แผง", "100"],
  ]) {
    const { id: product_id } = await app.api("products", { sku, name, base_unit: "เม็ด", category_id }, admin);
    await app.api("units", { product_id, unit, factor }, admin);
  }
  // A second request, for the approver to reject.
  const [{ id: warehouse_id }] = await app.rows("select id from warehouses where code='W0'");
  const [{ id: unit_id }] = await app.rows(
    "select u.id from product_units u join products p on p.id=u.product_id where p.sku='SKU9' and u.unit='box'",
  );
  const request = { warehouse_id, unit_id, quantity: "2", reason: "เหตุผลของผู้ขอ" };
  await app.api("purchases/requests", request, { token: await app.signIn("requester"), branch });
  // An order with line breaks in every name. Imported files and other programs may send them.
  const tall = (start, end) => start + "\n".repeat(120) + end;
  const { id: product_id } = await app.api(
    "products", { sku: "TALL", name: tall("ยาน้ำ", "แก้ไอ"), base_unit: "ขวด", category_id }, admin,
  );
  const { id: crate } = await app.api("units", { product_id, unit: tall("ลัง", "ใหญ่"), factor: "24" }, admin);
  const supplier = await app.api("suppliers", { code: "V11", name: tall("ผู้ขาย", "ชื่อยาว") }, admin);
  const items = [crate, unit_id].map((unit_id) => ({ unit_id, quantity: "1", unit_price: "10" }));
  await app.api("purchases", { supplier_id: supplier.id, warehouse_id, items }, admin);
  return admin;
}

const ordersOf = (app, supplier) =>
  app.rows(
    `select o.status, o.total::text, w.code warehouse,
      (select count(*)::int from purchase_order_items i where i.purchase_id=o.id) items
      from purchase_orders o join suppliers s on s.id=o.supplier_id join warehouses w on w.id=o.warehouse_id
      where s.code=$1 and o.number<>'PO1' order by o.created_at`,
    supplier,
  );
/** Searches the native list and takes the first result. */
async function choose(page, select, words, expected, title = "หน่วยสินค้า") {
  await doubleTap(page, select); // The second tap must not pick what is under it.
  const list = page.getByRole("dialog");
  await list.getByLabel("ค้นหา" + title, { exact: true }).fill(words);
  const first = list.getByRole("button").nth(1); // After the close button.
  assert.equal(await first.innerText(), expected);
  await first.tap();
  await list.waitFor({ state: "hidden" });
}
async function fillLine(page, form, index, [words, expected, quantity, price]) {
  await choose(page, form.getByLabel("หน่วยสินค้า", { exact: true }).nth(index), words, expected);
  await form.getByLabel("จำนวน").nth(index).fill(quantity);
  await form.getByLabel("ราคาต่อหน่วย").nth(index).fill(price);
}

async function request(app) {
  const { page, frame, problems, close } = await app.phone("requester", MODULE);
  const form = frame.getByRole("dialog");
  await button(frame, "ใบขอซื้อ").tap();
  await button(frame, "เพิ่มใบขอซื้อ").tap();
  await form.getByLabel("คลัง", { exact: true }).selectOption({ label: "W0" });
  await choose(page, form.getByLabel("หน่วยสินค้า", { exact: true }), "500 กล่อง", DRUG + " · " + PACK);
  await form.getByLabel("จำนวน").fill("4");
  await form.getByLabel("เหตุผล").fill("ของใกล้หมดชั้น");
  await button(form, "ยืนยัน").tap();
  await form.waitFor({ state: "hidden" });
  const card = frame.locator(".scroll tbody tr").filter({ hasText: DRUG });
  await card.waitFor();
  includesAll(await card.innerText(), ["4 × " + PACK, "W0 · คลังกลาง", "สมหญิง ผู้ขอซื้อ", "ของใกล้หมดชั้น"]);
  assert.deepEqual(problems, []);
  await close();
  console.log("PASS request with a searched pack, card shows names instead of ids");
}

async function order(app) {
  const { page, frame, problems, close } = await app.phone("requester", MODULE);
  const form = frame.getByRole("dialog", { name: "เพิ่มใบสั่งซื้อ" });
  const review = page.getByRole("dialog");
  const save = button(review, "บันทึกใบสั่งซื้อ");
  const sent = [];
  let drop = true;
  await page.route("**/api/v1/purchases", async (route) => {
    const post = route.request();
    if (post.method() !== "POST") return route.continue();
    sent.push({ key: post.headers()["idempotency-key"], ...post.postDataJSON() });
    if (!drop) return route.continue();
    drop = false;
    await route.fetch();
    await route.abort("failed");
  });
  await button(frame, "เพิ่มใบสั่งซื้อ").tap();
  await form.getByLabel("ผู้จำหน่าย", { exact: true }).selectOption({ label: "V3 · ผู้ขายจำลอง 3" });
  await form.getByLabel("คลัง", { exact: true }).selectOption({ label: "W0" });
  await fillLine(page, form, 0, ["500 กล่อง", DRUG + " · " + PACK, "10", "120"]);
  // A line added by mistake cannot be removed, but it can be emptied again.
  await button(form, "+ เพิ่มรายการสินค้า").tap();
  const mistake = form.getByLabel("หน่วยสินค้า", { exact: true }).nth(1);
  await choose(page, mistake, "สมมติ 8 box", "สินค้าสมมติ 8 · box (10 หน่วยฐาน)");
  await mistake.tap();
  await button(review, "ไม่เลือก").tap();
  await review.waitFor({ state: "hidden" });
  assert.equal(await mistake.inputValue(), "");
  await button(form, "+ เพิ่มรายการสินค้า").tap();
  // 17, 27 and 70 also contain a 7.
  await fillLine(page, form, 2, ["สมมติ 7 box", "สินค้าสมมติ 7 · box (10 หน่วยฐาน)", "3", "33.35"]);
  const price = form.getByLabel("ราคาต่อหน่วย").nth(2);
  await price.fill("33.355");
  await button(form, "ยืนยัน").tap();
  await frame.getByText(/รายการที่ 3: ราคาต่อหน่วย/).waitFor();
  await price.fill("33.35");

  const { x, y, width } = await form.boundingBox();
  await page.touchscreen.tap(x + width / 2, y - 8);
  await page.waitForTimeout(300);
  assert.equal(await form.count(), 1, "a tap beside the form keeps it open");

  await doubleTap(page, button(form, "ยืนยัน"));
  await page.waitForTimeout(500);
  assert.equal(await save.count(), 1, "the second tap does not answer the review");
  includesAll(await review.innerText(), [
    "V3 · ผู้ขายจำลอง 3", "W0 · คลังกลาง", DRUG, "10 × " + PACK, "หน่วยละ ฿120.00", "฿1,200.00",
    "3 × box (10 หน่วยฐาน)", "฿100.05", "ยอดรวม 2 รายการ", "฿1,300.05",
  ]);
  await button(review, "กลับไปแก้ไข").tap();
  const message = frame.getByText("ยังไม่ได้บันทึก กดยืนยันอีกครั้งเมื่อพร้อม");
  await message.waitFor();
  const shown = await message.boundingBox(), confirm = await button(form, "ยืนยัน").boundingBox();
  assert.ok(shown.y + shown.height < confirm.y, "messages stay clear of the confirm button");
  assert.equal(await form.getByLabel("จำนวน").first().inputValue(), "10");
  assert.deepEqual([sent, await ordersOf(app, "V3")], [[], []]);
  console.log("PASS order review in full, going back keeps the form and stores nothing");

  // The order is stored, but its answer never arrives.
  await button(form, "ยืนยัน").tap();
  await save.tap();
  await frame.getByText(/ยังยืนยันผลไม่ได้/).waitFor();
  await button(form, "ยืนยัน").tap();
  await review.getByText("ส่งซ้ำ").waitFor();
  await doubleTap(page, save);
  await form.waitFor({ state: "hidden" });
  // Messages stack up over the header, and a tap on one would hold it there.
  const saved = frame.getByText("บันทึกเรียบร้อย");
  await saved.waitFor();
  const blocks = await saved.evaluate((text) => {
    const { x, y, width, height } = text.getBoundingClientRect();
    return !!document.elementFromPoint(x + width / 2, y + height / 2).closest("[data-sonner-toast]");
  });
  assert.equal(blocks, false, "a tap goes through a message to the button under it");
  assert.deepEqual(await ordersOf(app, "V3"), [
    { status: "draft", total: "1300.05", warehouse: "W0", items: 2 },
  ]);
  assert.equal(new Set(sent.map((body) => body.key)).size, 1);
  for (const { supplier_id, warehouse_id, items } of sent) {
    assert.equal(items.length, 2, "the empty line is left out");
    for (const id of [supplier_id, warehouse_id, ...items.map((i) => i.unit_id)]) assert.match(id, UUID);
  }
  const card = frame.locator(".scroll tbody tr").filter({ hasText: "V3 · ผู้ขายจำลอง 3" });
  includesAll(await card.innerText(), ["฿1,300.05", "W0 · คลังกลาง", "ร่าง"]);
  console.log("PASS lost answer, second review and double tap store one order");

  // Only Android has a Back button, and this app runs in a browser. The page has
  // to report its dialogs and close the top one when the app asks for that.
  const reported = await page.evaluateHandle(() => {
    const states = [];
    window.addEventListener("message", ({ data }) => {
      const { action, open } = typeof data === "string" ? JSON.parse(data) : {};
      if (action === "dialog") states.push(open);
    });
    return states;
  });
  const details = frame.getByRole("dialog", { name: "รายละเอียดรายการ" });
  await button(card, "รายละเอียด").tap();
  await details.waitFor();
  await page.evaluate(() => document.querySelector("iframe").contentWindow.postMessage({ id: "back" }, "*"));
  await details.waitFor({ state: "hidden" });
  await page.waitForFunction((states) => states.length > 1, reported);
  assert.deepEqual(await reported.jsonValue(), [true, false]);
  console.log("PASS Back closes the open dialog of the page");

  await button(frame, "เพิ่มใบสั่งซื้อ").tap();
  await form.getByLabel("เลขที่ใบส่งสินค้า").fill("DN-9");
  const back = button(page, "‹ กลับเมนูบริหารร้าน · B1");
  await doubleTap(page, back);
  await button(review, "กลับไปกรอกต่อ").tap();
  await review.waitFor({ state: "hidden" });
  await page.waitForTimeout(300);
  assert.equal(await review.count(), 0, "a double tap asks once");
  assert.equal(await form.getByLabel("เลขที่ใบส่งสินค้า").inputValue(), "DN-9");
  await back.tap();
  await button(review, "ออกโดยไม่บันทึก").tap();
  await button(page, "เปิดโมดูล จัดซื้อ").waitFor();
  assert.deepEqual(problems, []);
  await close();
  console.log("PASS leaving an unsaved form asks first");
}

async function sheet(app) {
  const { page, frame, problems, close } = await app.phone("requester", MODULE);
  const form = frame.getByRole("dialog", { name: "เพิ่มใบสั่งซื้อ" });
  const link = frame.getByRole("dialog", { name: "ไม่พบบาร์โค้ดในทะเบียน" });
  const review = page.getByRole("dialog");
  await button(frame, "เพิ่มใบสั่งซื้อ").tap();
  await form.getByLabel("ผู้จำหน่าย", { exact: true }).selectOption({ label: "V7 · ผู้ขายจำลอง 7" });
  await form.getByLabel("คลัง", { exact: true }).selectOption({ label: "W0" });
  await form.getByText("เริ่มจากใบส่งสินค้า / Excel").tap();
  await form.locator("textarea").fill("BOX-7\t10\t120\nNEW-CARTON\t5\t33.5");
  await button(form, "นำเข้ารายการ (แทนรายการร่าง)").tap();
  await button(form, "เชื่อมหรือเพิ่มบาร์โค้ด").tap();
  await button(link, "หน่วยบรรจุใหม่").tap();
  await choose(page, link.getByLabel("สินค้า", { exact: true }), "SKU12", "สินค้าสมมติ 12 · SKU12", "สินค้า");
  await link.getByLabel("ชื่อหน่วยบรรจุใหม่").fill("ลัง");
  await link.getByLabel("จำนวนหน่วยฐานในหนึ่งหน่วยบรรจุใหม่").fill("48");
  await link.getByRole("checkbox").check();
  await button(link, "ยืนยันเชื่อมบาร์โค้ด").tap();
  await link.waitFor({ state: "hidden" });
  await form.getByLabel(/^ตรวจเอกสารต้นฉบับ/).check();
  await button(form, "ยืนยัน").tap();
  await button(review, "บันทึกใบสั่งซื้อ").waitFor();
  // The pack was created a moment ago, in this very form.
  includesAll(await review.innerText(), ["10 × box (10 หน่วยฐาน)", "5 × ลัง (48 หน่วยฐาน)", "฿167.50", "฿1,367.50"]);
  await button(review, "บันทึกใบสั่งซื้อ").tap();
  await form.waitFor({ state: "hidden" });
  assert.deepEqual(await ordersOf(app, "V7"), [{ status: "draft", total: "1367.50", warehouse: "W0", items: 2 }]);
  assert.deepEqual(problems, []);
  await close();
  console.log("PASS order from a pasted sheet with an unknown barcode linked as a new pack");
}

async function suppliers(app) {
  const { page, frame, problems, close } = await app.phone("requester", MODULE);
  const form = frame.getByRole("dialog");
  const card = (text) => frame.locator(".scroll tbody tr").filter({ hasText: text });
  await button(frame, "ผู้จำหน่าย").tap();
  await button(card("ผู้ขายจำลอง 8"), "แก้ไข").tap();
  await form.getByLabel("ชื่อ").fill("บริษัท เปลี่ยนชื่อ จำกัด");
  await button(form, "ยืนยัน").tap();
  await form.waitFor({ state: "hidden" });
  await button(frame, "สินค้าผู้จำหน่าย").tap();
  await button(frame, "เพิ่มสินค้าผู้จำหน่าย").tap();
  await form.getByLabel("ผู้จำหน่าย", { exact: true }).selectOption({ label: "V8 · บริษัท เปลี่ยนชื่อ จำกัด" });
  await choose(page, form.getByLabel("หน่วยสินค้า", { exact: true }), "500 กล่อง", DRUG + " · " + PACK);
  await form.getByLabel("ต้นทุน").fill("38.25");
  await button(form, "ยืนยัน").tap();
  await form.waitFor({ state: "hidden" });
  await card(DRUG).waitFor();
  includesAll(await card(DRUG).innerText(), ["V8 · บริษัท เปลี่ยนชื่อ จำกัด", PACK, "฿38.25"]);
  assert.deepEqual(await app.rows("select cost::numeric(18,2)::text from supplier_products"), [{ cost: "38.25" }]);
  assert.deepEqual(problems, []);
  await close();
  console.log("PASS supplier edit and supplier price, listed under the new name");
}

async function approve(app) {
  const { page, frame, problems, close } = await app.phone("approver", MODULE);
  const form = frame.getByRole("dialog"), review = page.getByRole("dialog");
  const card = (text) => frame.locator(".scroll tbody tr").filter({ hasText: text });
  await button(frame, "ใบขอซื้อ").tap();
  await card("สินค้าสมมติ 9").waitFor();
  // Reading other people's names needs the admin scope.
  includesAll(await card("สินค้าสมมติ 9").innerText(), ["2 × box (10 หน่วยฐาน)", "ดูชื่อไม่ได้", "เหตุผลของผู้ขอ"]);
  await button(card("สินค้าสมมติ 9"), "ปฏิเสธ").tap();
  await form.getByText("สินค้าสมมติ 9", { exact: true }).waitFor();
  assert.equal(await form.getByLabel("เหตุผล").inputValue(), "", "the requester's reason is not offered");
  await form.getByLabel("เหตุผล").fill("งบเดือนนี้เต็ม");
  await button(form, "ยืนยัน").tap();
  await form.waitFor({ state: "hidden" });
  assert.deepEqual(await app.rows("select reason, purchase_id from purchase_decisions"), [
    { reason: "งบเดือนนี้เต็ม", purchase_id: null },
  ]);
  console.log("PASS reject with the approver's own reason");

  await button(card(DRUG), "สร้างใบสั่งซื้อ").tap();
  await form.getByLabel("ผู้จำหน่าย", { exact: true }).selectOption({ label: "V4 · ผู้ขายจำลอง 4" });
  await form.getByLabel("ราคาต่อหน่วย").fill("45.50");
  const back = button(page, "‹ กลับเมนูบริหารร้าน · B1");
  const loaded = await hold(page, "**/api/v1/purchases/requests?q=*");
  await button(form, "ยืนยัน").tap();
  await back.tap();
  await button(review, "กลับไปกรอกต่อ").waitFor();
  loaded();
  await page.waitForTimeout(500);
  // The review is ready by now. It must not take the place of this question.
  assert.match(await review.innerText(), /ยังไม่ได้บันทึก/);
  await button(review, "กลับไปกรอกต่อ").tap();
  await button(review, "สร้างใบสั่งซื้อ").waitFor();
  includesAll(await review.innerText(), ["V4 · ผู้ขายจำลอง 4", "ของใกล้หมดชั้น", DRUG, "4 × " + PACK, "฿182.00"]);
  await button(review, "สร้างใบสั่งซื้อ").tap();
  await form.waitFor({ state: "hidden" });
  assert.deepEqual(await ordersOf(app, "V4"), [{ status: "draft", total: "182.00", warehouse: "W0", items: 1 }]);
  console.log("PASS request becomes an order after a review, questions wait for each other");

  await button(frame, "ใบสั่งซื้อ").tap();
  await card("V4 · ผู้ขายจำลอง 4").waitFor(); // The new order moves the others down.
  const ask = async () => {
    await button(card("V3 · ผู้ขายจำลอง 3"), "อนุมัติ").tap();
    await button(form, "ยืนยัน").tap();
    await button(review, "อนุมัติใบสั่งซื้อ").waitFor();
  };
  await ask();
  includesAll(await review.innerText(), [
    "V3 · ผู้ขายจำลอง 3", "W0 · คลังกลาง", DRUG, "10 × " + PACK, "฿1,200.00", "3 × box (10 หน่วยฐาน)", "฿100.05", "฿1,300.05",
  ]);
  await button(review, "ยังไม่อนุมัติ").tap();
  await review.waitFor({ state: "hidden" });
  assert.equal((await ordersOf(app, "V3"))[0].status, "draft");
  await button(form, "ยกเลิก").tap();
  await ask();
  const answered = await hold(page, "**/api/v1/purchases/approve");
  await button(review, "อนุมัติใบสั่งซื้อ").tap();
  await review.waitFor({ state: "hidden" });
  await back.tap();
  await review.getByText("กำลังส่งรายการ").waitFor(); // The result is not known yet.
  await button(review, "รอผลก่อน").tap();
  answered();
  await form.waitFor({ state: "hidden" });
  assert.equal((await ordersOf(app, "V3"))[0].status, "posted");
  await button(card("V3 · ผู้ขายจำลอง 3"), "อนุมัติ").waitFor({ state: "hidden" });
  // The supplier's invoice has a number of its own. Ours must not be offered.
  await button(card("V3 · ผู้ขายจำลอง 3"), "ตั้งเจ้าหนี้").tap();
  await form.getByText("V3 · ผู้ขายจำลอง 3").waitFor();
  assert.equal(await form.getByLabel("เลขที่").inputValue(), "");
  assert.equal(await form.getByLabel("ยอดรวม").inputValue(), "1300.05");
  assert.deepEqual(problems, []);
  await close();
  console.log("PASS approval shows every line and its price, and waits for a clear yes");
}

/** What people typed into other fields must not hide what is being approved. */
async function typedTexts(app, admin) {
  const { page, frame, problems, close } = await app.phone("approver", MODULE);
  const form = frame.getByRole("dialog"), review = page.getByRole("dialog");
  const ask = async () => {
    await button(frame.locator(".scroll tbody tr").filter({ hasText: "V11 · ผู้ขาย ชื่อยาว" }), "อนุมัติ").tap();
    await button(form, "ยืนยัน").tap();
    await button(review, "อนุมัติใบสั่งซื้อ").waitFor();
  };
  await ask();
  includesAll(await review.innerText(), ["V11 · ผู้ขาย ชื่อยาว", "ยาน้ำ แก้ไอ", "1 × ลัง ใหญ่ (24 หน่วยฐาน)"]);
  const last = await review.getByText("สินค้าสมมติ 9", { exact: true }).boundingBox();
  const total = await review.getByText("ยอดรวม 2 รายการ").boundingBox();
  assert.ok(last.y + last.height < total.y, "both products can be seen without scrolling");
  await button(review, "ยังไม่อนุมัติ").tap();
  await review.waitFor({ state: "hidden" });
  await button(form, "ยกเลิก").tap();

  // A newer order has the id of this one as the number of its delivery note.
  const [{ id, warehouse_id }] = await app.rows(
    "select o.id, o.warehouse_id from purchase_orders o join suppliers s on s.id=o.supplier_id where s.code='V11'",
  );
  const [{ id: supplier_id }] = await app.rows("select id from suppliers where code='V9'");
  const [{ id: unit_id }] = await app.rows(
    "select u.id from product_units u join products p on p.id=u.product_id where p.sku='SKU9' and u.unit='box'",
  );
  const items = [{ unit_id, quantity: "1", unit_price: "1" }];
  await app.api(
    "purchases", { supplier_id, warehouse_id, document_number: id, document_date: "2026-12-29", items }, admin,
  );
  await ask();
  await button(review, "อนุมัติใบสั่งซื้อ").tap();
  await form.waitFor({ state: "hidden" });
  const stored = async (supplier) => (await ordersOf(app, supplier)).map((order) => order.status);
  assert.deepEqual([await stored("V11"), await stored("V9")], [["posted"], ["draft"]]);
  assert.deepEqual(problems, []);
  await close();
  console.log("PASS an approval shows its goods and finds its order, whatever was typed elsewhere");
}

async function smallPhone(app) {
  // The purchasing role cannot list warehouses, only the ones of its own branch.
  const { page, frame, problems, close } = await app.phone("buyer", MODULE, { width: 320, height: 480 });
  const form = frame.getByRole("dialog"), review = page.getByRole("dialog");
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  await button(frame, "เพิ่มใบสั่งซื้อ").tap();
  const warehouse = form.getByLabel("คลัง", { exact: true });
  await warehouse.locator("option", { hasText: "W1" }).waitFor({ state: "attached" });
  assert.deepEqual(await warehouse.locator("option").allInnerTexts(), ["เลือกคลัง", "W1"]);
  await warehouse.selectOption({ label: "W1" });
  await form.getByLabel("ผู้จำหน่าย", { exact: true }).selectOption({ label: "V5 · ผู้ขายจำลอง 5" });
  await form.getByText("เริ่มจากใบส่งสินค้า / Excel").tap();
  const edge = await form.locator("textarea").evaluate((el) => getComputedStyle(el).borderTopWidth);
  assert.equal(edge, "1px", "the paste field can be seen");
  await fillLine(page, form, 0, ["500 กล่อง", DRUG + " · " + PACK, "1", "99.99"]);
  assert.equal(await form.getByLabel("จำนวน").first().getAttribute("inputmode"), "decimal");
  assert.ok(await form.evaluate((el) => el.scrollWidth <= el.clientWidth), "form fits 320 px");
  await button(form, "ยืนยัน").tap();
  await button(review, "บันทึกใบสั่งซื้อ").waitFor();
  assert.ok(await fits(), "review fits 320 px");
  const last = await button(review, "กลับไปแก้ไข").boundingBox();
  assert.ok(last.y + last.height <= 480, "both answers are on the screen");
  await button(review, "บันทึกใบสั่งซื้อ").tap();
  await form.waitFor({ state: "hidden" });
  assert.deepEqual(await ordersOf(app, "V5"), [{ status: "draft", total: "99.99", warehouse: "W1", items: 1 }]);
  assert.deepEqual(problems, []);
  await close();
  console.log("PASS buyer without the inventory scope orders for the branch on a 320 px phone");
}

async function lateAnswer(app) {
  const { page, frame, close } = await app.phone("requester", MODULE, { clock: true });
  const form = frame.getByRole("dialog"), review = page.getByRole("dialog");
  await button(frame, "เพิ่มใบสั่งซื้อ").tap();
  await form.getByLabel("ผู้จำหน่าย", { exact: true }).selectOption({ label: "V6 · ผู้ขายจำลอง 6" });
  await form.getByLabel("คลัง", { exact: true }).selectOption({ label: "W0" });
  await fillLine(page, form, 0, ["500 กล่อง", DRUG + " · " + PACK, "1", "10"]);
  await button(form, "ยืนยัน").tap();
  await button(review, "บันทึกใบสั่งซื้อ").waitFor();
  // The form gives up after 120 seconds. The review has to end before that.
  await page.clock.fastForward(91000);
  await review.waitFor({ state: "hidden" });
  await frame.getByText(/หมดเวลาตรวจทาน/).waitFor();
  assert.equal(await form.getByLabel("จำนวน").inputValue(), "1");
  assert.deepEqual(await ordersOf(app, "V6"), []);
  await close();
  console.log("PASS a review left open expires without sending the order");
}

async function main() {
  amounts();
  const app = await start();
  try {
    const admin = await prepare(app);
    await Promise.all([
      request(app).then(() => order(app)).then(() => approve(app)).then(() => typedTexts(app, admin)),
      sheet(app).then(() => suppliers(app)),
      smallPhone(app),
      lateAnswer(app),
    ]);
  } catch (error) {
    error.message = error.message.replaceAll(app.password, "[redacted]");
    throw error;
  } finally {
    await app.close();
  }
}
main().catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
