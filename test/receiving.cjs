// Receiving goods on a phone and sending them back, each by an account that may
// do it. One of them has no inventory scope, like the built-in purchasing role.
const assert = require("node:assert/strict");
const { thaiDate, trim, unscaled } = require("../names.ts");
const { start, button, doubleTap, enterBarcode, hold, includesAll, loseFirstAnswer, quota } = require("./app.cjs");

const MODULE = "จัดซื้อ";
const PARA = "พาราเซตามอล 500 มิลลิกรัม ชนิดเม็ดเคลือบฟิล์ม (ยาสามัญประจำบ้าน)";
const AMOX = "อะม็อกซีซิลลิน 500 มิลลิกรัม แคปซูล";
const GONE = "ยาที่เลิกขายแล้ว 10 มิลลิกรัม";
const BATCH = "รับสินค้ายกลัง / ลังรวมตามใบส่งสินค้า";
const CONFIRM = "รับเข้าสต็อก", EDIT = "กลับไปแก้ไข";
const LOST = /ยังยืนยันผลไม่ได้/;

function formats() {
  assert.deepEqual(["1000.000000", "12.500000", "0.000000", "7"].map(trim), ["1000", "12.5", "0", "7"]);
  assert.equal(unscaled(300000000000000n, 12), "300.000000000000");
  assert.equal(unscaled(5n, 6), "0.000005");
  assert.equal(thaiDate("2028-11-30"), "30 พ.ย. 2571 (ค.ศ. 2028)");
  assert.equal(thaiDate("2027-01-05"), "5 ม.ค. 2570 (ค.ศ. 2027)");
  console.log("PASS quantities and dates of the review");
}

async function prepare(app) {
  const id = async (table, code) => (await app.rows(`select id from ${table} where code=$1`, code))[0].id;
  const branch = await id("branches", "B1");
  const admin = { token: await app.signIn("demo-1"), branch };
  for (const [subject, staff_no, name, permissions] of [
    ["receiver", "E71", "สมพร ผู้รับของ", ["read", "purchase", "inventory", "central"]],
    ["branchbuyer", "E72", "สมศรี จัดซื้อสาขา", ["read", "purchase"]],
    ["keeper", "E73", "สมศักดิ์ หัวหน้าคลัง", ["read", "purchase", "inventory", "central", "catalog", "approve"]],
  ]) {
    const { id: role_id } = await app.api("admin/roles", { code: subject }, admin);
    for (const scope of permissions)
      await app.api("admin/grant", { role_id, permission_id: await id("permissions", scope) }, admin);
    const account = { subject, password: app.password, role_id, staff_no, name, branch_id: branch };
    await app.api("admin/users", account, admin);
  }
  const [{ id: category_id }] = await app.rows("select id from product_categories limit 1");
  const packs = {};
  for (const [name, sku, base_unit, unit, factor, barcode] of [
    [PARA, "TH-1", "เม็ด", "กล่อง 10 แผง", "100", "8850001"],
    [AMOX, "TH-2", "แคปซูล", "กล่อง 50 แผง", "500", "8850002"],
    [GONE, "TH-3", "เม็ด", "ขวด", "50", "8850003"],
  ]) {
    const { id: product_id } = await app.api("products", { sku, name, base_unit, category_id }, admin);
    packs[name] = (await app.api("units", { product_id, unit, factor }, admin)).id;
    await app.api("products/link-barcode", { barcode, product_id, unit_id: packs[name] }, admin);
  }
  for (const [supplier, warehouse, lines] of [
    ["V3", "W0", [[PARA, "5"], [AMOX, "2"]]],
    ["V4", "W0", [[PARA, "3"]]],
    ["V5", "W1", [[PARA, "2"], [AMOX, "1"]]],
    ["V6", "W0", [[PARA, "10"]]],
    ["V7", "W0", [[AMOX, "1"]]],
    ["V8", "W0", [[GONE, "1"]]],
  ]) {
    const order = await app.api("purchases", {
      supplier_id: await id("suppliers", supplier),
      warehouse_id: await id("warehouses", warehouse),
      items: lines.map(([name, quantity]) => ({ unit_id: packs[name], quantity, unit_price: "120" })),
      document_number: "DN-" + supplier,
      document_date: "2026-12-28",
    }, admin);
    await app.api("purchases/approve", { id: order.id }, admin);
  }
  const [{ id: line_id }] = await app.rows(
    "select i.id from purchase_order_items i join products p on p.id=i.product_id where p.sku='TH-3'",
  );
  await app.api("purchases/receive", { line_id, quantity: "50", lot: "OLD-1", expires_on: "2028-01-31" }, admin);
  await app.rows("update products set archived_at=now() where sku='TH-3'");
  return admin;
}

const stored = (app, supplier) =>
  app.rows(
    `select b.lot, trim_scale(i.quantity)::text quantity from goods_receipt_items i
      join inventory_batches b on b.id=i.batch_id join purchase_orders o on o.id=i.purchase_id
      join suppliers s on s.id=o.supplier_id where s.code=$1 and o.number<>'PO1' order by b.lot`,
    supplier,
  );

/** The order details of one supplier, with the ways to fill in a delivery. */
async function delivery({ page, frame }, supplier) {
  const card = (text) => frame.locator(".scroll tbody tr").filter({ hasText: text });
  const detail = frame.getByRole("dialog", { name: "รายละเอียดรายการ" });
  const form = detail.locator("form"), item = (index) => form.locator(".linebox").nth(index);
  const review = page.getByRole("dialog");
  const open = async () => {
    await button(card(supplier), "รายละเอียด").tap();
    await button(detail, BATCH).waitFor();
  };
  const scan = async (index, code) => {
    await button(item(index), "สแกนบาร์โค้ดหน่วยบรรจุ").tap();
    await enterBarcode(page, code);
  };
  const field = (index, name) => item(index).locator("input").nth(["quantity", "lot", "expiry"].indexOf(name));
  const fill = async (index, code, quantity, lot, expiry) => {
    if (index) await button(form, "+ เพิ่มรายการหรือ LOT").tap();
    await scan(index, code);
    await item(index).getByText("บาร์โค้ดที่ตรวจพบ: " + code).waitFor();
    await field(index, "quantity").fill(quantity);
    await field(index, "lot").fill(lot);
    await field(index, "expiry").fill(expiry);
  };
  const submit = async () => {
    await form.getByRole("checkbox").check();
    await button(form, "ยืนยันรับสินค้าทั้งชุด").tap();
  };
  const refused = async (message) => {
    await submit();
    await frame.getByText(message, { exact: true }).waitFor();
  };
  await open();
  return { card, detail, form, review, open, scan, field, fill, submit, refused };
}

async function batch(app) {
  const phone = await app.phone("receiver", MODULE), { page, frame, problems, close } = phone;
  const sent = await loseFirstAnswer(page, "purchases/receive-batch");
  const { card, detail, form, review, field, fill, submit, refused } = await delivery(phone, "V3");
  assert.match(await detail.innerText(), /สั่ง 5 × กล่อง 10 แผง \(100 หน่วยฐาน\)\s+ค้างรับ 500 หน่วยฐาน/);
  await button(detail, BATCH).tap();
  await form.waitFor();
  for (const name of ["รับสินค้า", "สแกนรับสินค้าตามใบสั่งซื้อ", "ปิดรายการรับแบบชุด"])
    assert.equal(await button(detail, name).count(), 0, name + " would replace the lines being typed");

  await fill(0, "8850001", "3", "PA-1", "2028-11-30");
  assert.equal(await field(0, "lot").getAttribute("autocapitalize"), "characters");
  assert.equal(await field(0, "lot").getAttribute("autocorrect"), "off");
  await fill(1, "8850002", "2", "AM-1", "2020-01-31");
  await fill(2, "8850001", "3", "PA-1", "2028-10-31");
  await refused("รายการที่ 2: หมดอายุแล้วเมื่อ 31 ม.ค. 2563 (ค.ศ. 2020)");
  await field(1, "expiry").fill("2028-05-31");
  await refused("รายการที่ 3: เกินยอดค้างรับ 500 เม็ด"); // 3 + 3 packs in two lots, 5 ordered.
  await field(2, "quantity").fill("2");
  await refused("รายการที่ 3: LOT PA-1 หมดอายุไม่ตรงกับรายการที่ 1");
  await field(2, "lot").fill("PA-2");
  await field(2, "expiry").fill("2571-10-31"); // A year in พ.ศ., as pasted from a sheet.
  await submit();
  await review.getByText(/ปีหมดอายุไกลผิดปกติ/).waitFor();
  await button(review, EDIT).tap();
  await review.waitFor({ state: "hidden" });
  await field(2, "expiry").fill("2028-10-31");
  console.log("PASS a refused delivery names the line");

  await doubleTap(page, button(detail, "ปิด"));
  await button(review, "กลับไปกรอกต่อ").tap();
  await review.waitFor({ state: "hidden" });
  assert.equal(await field(2, "lot").inputValue(), "PA-2");
  assert.deepEqual([sent, await stored(app, "V3")], [[], []]);

  // Everything is stored, but the answer never arrives. Now nothing is left to
  // receive, and the same delivery still has to go through.
  await submit();
  await button(review, CONFIRM).waitFor();
  includesAll(await review.innerText(), [
    "V3 · ผู้ขายจำลอง 3", "W0 · คลังกลาง", "DN-V3 · 28 ธ.ค. 2569 (ค.ศ. 2026)", "รับครบตามใบสั่งซื้อ",
    PARA, "3 × กล่อง 10 แผง (100 หน่วยฐาน)", "LOT PA-1", "หมดอายุ 30 พ.ย. 2571 (ค.ศ. 2028)", "300 เม็ด",
    AMOX, "LOT AM-1", "1,000 แคปซูล", "LOT PA-2", "200 เม็ด",
  ]);
  await button(review, CONFIRM).tap();
  await frame.getByText(LOST).waitFor();
  await submit();
  await review.getByText("ส่งซ้ำ").waitFor();
  await doubleTap(page, button(review, CONFIRM));
  await form.waitFor({ state: "hidden" });
  assert.equal(new Set(sent).size, 1);
  assert.deepEqual(await stored(app, "V3"), [
    { lot: "AM-1", quantity: "1000" }, { lot: "PA-1", quantity: "300" }, { lot: "PA-2", quantity: "200" },
  ]);
  console.log("PASS delivery reviewed in full, lost answer and double tap store it once");

  await button(frame, "เอกสารตรวจรับสินค้า").tap();
  await card("DN-V3").waitFor();
  includesAll(await card("DN-V3").innerText(), ["V3 · ผู้ขายจำลอง 3", "W0 · คลังกลาง", "สมพร ผู้รับของ"]);
  await button(frame, "ประวัติรับสินค้า").tap();
  await card("PA-2").waitFor();
  includesAll(await card("PA-2").innerText(), [
    PARA + " · LOT PA-2", "31 ต.ค. 2571 (ค.ศ. 2028)", "200 เม็ด", "V3 · ผู้ขายจำลอง 3", "W0 · คลังกลาง",
  ]);
  includesAll(await frame.locator(".scroll").innerText(), [GONE + " · LOT OLD-1"]);
  // The API searches ids, so a number from a card or a paper needs the help of the app.
  const [{ number }] = await app.rows(
    "select o.number from purchase_orders o join suppliers s on s.id=o.supplier_id where s.code='V8' and o.number<>'PO1'",
  );
  const words = frame.getByLabel("ค้นหารายการ");
  await words.fill(number.slice(0, 8));
  await card("PA-2").waitFor({ state: "hidden" });
  await card("OLD-1").waitFor();
  includesAll(await card("OLD-1").innerText(), [number.slice(0, 8), "V8 · ผู้ขายจำลอง 8"]);
  assert.equal(await frame.locator(".scroll tbody tr").count(), 1);
  await words.fill("");
  await card("PA-2").waitFor();
  console.log("PASS history and documents show names instead of ids, and are found by the order number");

  const back = frame.getByRole("dialog", { name: "คืนผู้จำหน่าย" }), quantity = back.getByLabel("จำนวน");
  await button(card("PA-1"), "คืนผู้จำหน่าย").tap();
  await back.getByText(PARA + " · LOT PA-1").waitFor();
  assert.equal(await quantity.inputValue(), "", "sending back everything is not offered");
  await quantity.fill("301");
  await button(back, "ยืนยัน").tap();
  await frame.getByText("คืนได้ไม่เกินที่รับไว้ 300 เม็ด").waitFor();
  await quantity.fill("20");
  await button(back, "ยืนยัน").tap();
  await button(review, "คืนผู้จำหน่าย").waitFor();
  includesAll(await review.innerText(), ["V3 · ผู้ขายจำลอง 3", "W0 · คลังกลาง", PARA, "LOT PA-1", "20 เม็ด"]);
  await doubleTap(page, button(review, "คืนผู้จำหน่าย"));
  await back.waitFor({ state: "hidden" });
  assert.deepEqual(await app.rows("select trim_scale(quantity)::text quantity from supplier_return_items"), [{ quantity: "20" }]);
  // The API lists the central stock elsewhere, and PA-2 expires before this lot.
  await button(card("PA-1"), "คืนผู้จำหน่าย").tap();
  await quantity.fill("300");
  await button(back, "ยืนยัน").tap();
  await frame.getByText("คืนได้ไม่เกิน 280 เม็ด ตามที่เหลือในคลัง", { exact: true }).waitFor();
  assert.deepEqual(problems, []);
  await close();
  console.log("PASS return names product and lot, starts empty, leaves the stock once and knows what is left of the lot");
}

async function oneByOne(app) {
  const phone = await app.phone("receiver", MODULE), { page, frame, problems, close } = phone;
  await loseFirstAnswer(page, "purchases/receive-batch");
  const { detail, form, review, open, field, fill, submit } = await delivery(phone, "V4");
  await button(detail, BATCH).tap();
  await fill(0, "8850001", "1", "PB-1", "2028-11-30");
  await submit();
  await button(review, CONFIRM).tap();
  await frame.getByText(LOST).waitFor();
  await field(0, "quantity").fill("2");
  await submit();
  await button(review, CONFIRM).tap();
  await frame.getByText(/ข้อมูลเปลี่ยนจากคำขอเดิม/).waitFor();
  await submit();
  await review.getByText("ส่งซ้ำ").waitFor(); // This refusal means that the first try was stored.
  await button(review, EDIT).tap();
  await review.waitFor({ state: "hidden" });
  await frame.getByText("รอบนี้ยังไม่ได้ส่ง แต่รอบก่อนอาจบันทึกไปแล้ว กดยืนยันอีกครั้งเมื่อพร้อม").waitFor();
  assert.deepEqual(await stored(app, "V4"), [{ lot: "PB-1", quantity: "100" }]);
  assert.deepEqual(problems, ["409 /api/v1/purchases/receive-batch"]);
  // Nobody may be told that this was not stored, or it will be typed in again.
  const inDoubt = async (choice) => {
    await button(review, choice).waitFor();
    includesAll(await review.innerText(), ["ยังไม่รู้ว่าบันทึกแล้วหรือไม่", "ระบบจะไม่บันทึกซ้ำ", "อาจถูกบันทึกไปแล้ว"]);
    await button(review, choice).tap();
    await review.waitFor({ state: "hidden" });
  };
  await button(page, "‹ กลับเมนูบริหารร้าน · B1").tap();
  await inDoubt("กลับไปส่งอีกครั้ง");
  await button(detail, "ปิด").tap();
  await inDoubt("ปิดเลย");
  await detail.waitFor({ state: "hidden" });
  console.log("PASS a delivery changed after a lost answer is not stored twice, and closing it says so");

  const single = frame.getByRole("dialog", { name: "รับสินค้า" });
  await open();
  await button(detail, "รับสินค้า").tap();
  await single.getByLabel("เลขล็อต").fill("PB-2");
  await single.getByLabel("หมดอายุ").fill("2028-12-31");
  await single.getByLabel("จำนวน").fill("2"); // Boxes, typed where the form wants tablets.
  await button(single, "ยืนยัน").tap();
  await button(review, CONFIRM).waitFor();
  includesAll(await review.innerText(), [
    PARA, "เท่ากับ 0.02 × กล่อง 10 แผง (100 หน่วยฐาน)", "2 เม็ด", "LOT PB-2", "31 ธ.ค. 2571 (ค.ศ. 2028)",
    "ยังค้างรับ 1 จาก 1 รายการ",
  ]);
  await button(review, EDIT).tap();
  await review.waitFor({ state: "hidden" });
  await single.getByLabel("จำนวน").fill("201");
  await button(single, "ยืนยัน").tap();
  await frame.getByText("เกินยอดค้างรับ 200 เม็ด").waitFor();
  await single.getByLabel("จำนวน").fill("200");
  // The review takes no taps for a moment only. Looking at every change of the page
  // finds that moment on a slow machine too.
  await page.evaluate((name) => {
    new MutationObserver(() => {
      window.tookNoTaps ||= [...document.querySelectorAll("[role=dialog] button:disabled")].some((item) => item.textContent === name);
    }).observe(document.body, { childList: true, subtree: true, attributes: true });
  }, CONFIRM);
  await doubleTap(page, button(single, "ยืนยัน"));
  await button(review, CONFIRM).waitFor();
  await page.waitForTimeout(500);
  assert.equal(await button(review, CONFIRM).count(), 1, "the second tap does not answer the review");
  assert.ok(await page.evaluate("window.tookNoTaps"), "the review takes no taps at first");
  await doubleTap(page, button(review, CONFIRM));
  await single.waitFor({ state: "hidden" });
  assert.deepEqual(await stored(app, "V4"), [{ lot: "PB-1", quantity: "100" }, { lot: "PB-2", quantity: "200" }]);
  assert.equal(problems.length, 1);
  await close();
  console.log("PASS goods received one by one name the product and the size of the packs");
}

async function branchBuyer(app) {
  const phone = await app.phone("branchbuyer", MODULE), { frame, problems, close } = phone;
  const { card, detail, form, review, open, fill, submit } = await delivery(phone, "V5");
  await button(detail, BATCH).tap();
  await fill(0, "8850002", "1", "BU-1", "2028-05-31");
  await submit();
  await button(review, CONFIRM).tap();
  await form.waitFor({ state: "hidden" });
  const single = frame.getByRole("dialog", { name: "รับสินค้า" });
  await open();
  await button(detail, "รับสินค้า").tap();
  await single.getByLabel("เลขล็อต").fill("BU-2");
  await single.getByLabel("หมดอายุ").fill("2028-06-30");
  await single.getByLabel("จำนวน").fill("200");
  await button(single, "ยืนยัน").tap();
  await button(review, CONFIRM).tap();
  await single.waitFor({ state: "hidden" });
  await button(frame, "ประวัติรับสินค้า").tap();
  await card(AMOX).waitFor();
  includesAll(await card(AMOX).innerText(), [AMOX + " · LOT BU-1", "31 พ.ค. 2571 (ค.ศ. 2028)", "500 แคปซูล", "W1 · สาขาจำลอง 1"]);
  // Only documents name the lot for this account, and single goods have none.
  includesAll(await card(PARA).innerText(), [PARA + " · ไม่มีสิทธิ์ดู LOT", "200 เม็ด"]);
  assert.deepEqual(problems.filter((problem) => !problem.endsWith("purchases/receipt-document")), []);
  await close();
  console.log("PASS receiving for a branch without the inventory scope");
}

/** Some of a delivery broke, some is held for a customer, and then the lot is recalled. */
async function sendBack(app, admin) {
  const { page, frame, problems, close } = await app.phone("branchbuyer", MODULE);
  const review = page.getByRole("dialog"), back = frame.getByRole("dialog", { name: "คืนผู้จำหน่าย" });
  const send = async (quantity) => {
    await back.getByLabel("จำนวน").fill(quantity);
    await button(back, "ยืนยัน").tap();
  };
  const refused = async (quantity, message) => {
    await send(quantity);
    await frame.getByText(message, { exact: true }).waitFor();
  };
  const [shelf] = await app.rows(
    "select i.warehouse_id, i.batch_id from inventory_balances i join inventory_batches b on b.id=i.batch_id where b.lot='BU-1'",
  );
  await app.api("inventory/adjust", { ...shelf, quantity: "30", direction: "remove", reason: "แตก" }, admin);
  await button(frame, "ประวัติรับสินค้า").tap();
  await button(frame.locator(".scroll tbody tr").filter({ hasText: "BU-1" }), "คืนผู้จำหน่าย").tap();
  await refused("501", "คืนได้ไม่เกินที่รับไว้ 500 แคปซูล");
  await refused("500", "คืนได้ไม่เกิน 470 แคปซูล ตามที่เหลือในคลัง");

  // Recalled goods cannot be sold any more, but they still go back to the supplier.
  const expires_at = new Date(Date.now() + 86400000).toISOString();
  await app.api("inventory/reserve", { ...shelf, quantity: "20", expires_at }, admin);
  await app.api("inventory/recall", { batch_id: shelf.batch_id, reference: "RC-9", reason: "ผู้ผลิตแจ้ง" }, admin);
  await refused("470", "คืนได้ไม่เกิน 450 แคปซูล เพราะจองไว้ 20 แคปซูล");

  // The API hides the central stock from some accounts. Then only the API can tell.
  const balances = "**/api/v1/inventory/balances?*";
  await page.route(balances, (route) => route.fulfill({ json: [] }));
  await send("470");
  await button(review, EDIT).tap();
  await review.waitFor({ state: "hidden" });
  await page.unroute(balances);

  // The first try never arrives, and the API refuses the second for good. Nothing can
  // be stored any more, so the third is checked against the stock like a new one.
  await page.route("**/api/v1/purchases/return", (route) => route.abort("failed"), { times: 1 });
  await send("450");
  await button(review, "คืนผู้จำหน่าย").tap();
  await frame.getByText(LOST).waitFor();
  await send("470");
  await review.getByText("ส่งซ้ำ").waitFor();
  await button(review, "คืนผู้จำหน่าย").tap();
  await frame.getByText(/ไม่ผ่านเงื่อนไข/).waitFor();
  await button(back, "ปิด").tap();
  await review.getByText("ข้อมูลที่กรอกยังไม่ได้บันทึก").waitFor(); // Now this is certain again.
  await button(review, "กลับไปกรอกต่อ").tap();
  await review.waitFor({ state: "hidden" });
  await app.api("inventory/adjust", { ...shelf, quantity: "10", direction: "remove", reason: "แตก" }, admin);
  await refused("470", "คืนได้ไม่เกิน 440 แคปซูล เพราะจองไว้ 20 แคปซูล");
  await frame.getByText(LOST).waitFor({ state: "hidden" }); // The same message comes again.

  const sent = await loseFirstAnswer(page, "purchases/return");
  await send("440");
  await button(review, "คืนผู้จำหน่าย").tap();
  await frame.getByText(LOST).waitFor();
  await button(back, "ยืนยัน").tap();
  await review.getByText("ส่งซ้ำ").waitFor(); // It is stored already, so nothing is left to send.
  await button(review, "คืนผู้จำหน่าย").tap();
  await back.waitFor({ state: "hidden" });
  assert.equal(new Set(sent).size, 1);
  assert.deepEqual(
    await app.rows(
      `select trim_scale(s.quantity)::text returned, trim_scale(i.on_hand)::text kept from supplier_return_items s
        join goods_receipt_items r on r.id=s.received_id
        join inventory_balances i on i.batch_id=r.batch_id and i.warehouse_id=r.warehouse_id where r.batch_id=$1`,
      shelf.batch_id,
    ),
    [{ returned: "440", kept: "20" }],
  );
  assert.deepEqual(
    problems.filter((problem) => !problem.endsWith("purchases/receipt-document")),
    ["409 /api/v1/purchases/return"],
  );
  await close();
  console.log("PASS only what is left of a delivery goes back, also after a recall, a refusal or a lost answer");
}

async function keeper(app) {
  const phone = await app.phone("keeper", MODULE), { page, frame, problems, close } = phone;
  const { detail, form, review, open, scan, field, fill, submit } = await delivery(phone, "V6");
  const unknown = frame.getByRole("dialog", { name: "ไม่พบบาร์โค้ดในทะเบียน" });
  const back = () => page.evaluate(() => document.querySelector("iframe").contentWindow.postMessage({ id: "back" }, "*"));
  await button(detail, BATCH).tap();
  await fill(0, "8850001", "4", "PC-1", "2028-11-30");
  await scan(0, "8850099");
  await unknown.waitFor();
  // The page has loaded a hundred products, and this one is not among them.
  await unknown.getByLabel("สินค้า", { exact: true }).tap();
  await review.getByRole("textbox").fill("อะม็อก");
  await review.getByRole("button").nth(1).tap();
  await review.waitFor({ state: "hidden" });
  await page.waitForTimeout(500);
  assert.match(await unknown.getByLabel("สินค้า", { exact: true }).evaluate((select) => select.selectedOptions[0].text), /^อะม็อกซีซิลลิน/);
  await button(unknown, "ปิด").tap();
  await button(review, "ปิดโดยไม่บันทึก").tap();
  await unknown.waitFor({ state: "hidden" });
  await scan(0, "8850099");
  await unknown.waitFor();
  await back(); // Nothing is typed in the dialog on top, so it just closes.
  await unknown.waitFor({ state: "hidden" });
  assert.equal(await field(0, "lot").inputValue(), "PC-1");
  await back();
  await button(review, "กลับไปกรอกต่อ").tap();
  await review.waitFor({ state: "hidden" });
  assert.equal(await field(0, "lot").inputValue(), "PC-1");
  await back();
  await button(review, "ปิดโดยไม่บันทึก").tap();
  await form.waitFor({ state: "hidden" });
  assert.deepEqual([problems, await stored(app, "V6")], [[], []]);
  console.log("PASS Back closes one dialog at a time and asks before a delivery is lost");

  // Reading a photo takes long and stores nothing. It keeps nobody in the form.
  await open();
  await button(detail, BATCH).tap();
  await fill(0, "8850001", "4", "PC-1", "2028-11-30");
  await page.route("**/api/v1/purchases/recognize-document", () => {}); // Never answers.
  await form.getByText("AI อ่านภาพใบส่งสินค้า (ตัวช่วยร่าง)").tap();
  const photo = { name: "note.jpg", mimeType: "image/jpeg", buffer: Buffer.from([255, 216, 255, 217]) };
  await form.locator('input[accept="image/jpeg"]').setInputFiles(photo);
  await button(form, "ส่งภาพให้อ่านข้อความ").tap();
  await form.locator("fieldset:disabled").waitFor({ state: "attached" });
  await button(detail, "ปิด").tap();
  await button(review, "ปิดโดยไม่บันทึก").tap();
  await form.waitFor({ state: "hidden" });

  await open();
  await button(detail, BATCH).tap();
  await fill(0, "8850001", "4", "PC-2", "2028-11-30");
  const answered = await hold(page, "**/api/v1/purchases/receive-batch");
  await submit();
  await button(review, CONFIRM).tap();
  await review.waitFor({ state: "hidden" });
  await button(detail, "ปิด").tap();
  await frame.getByText("กำลังส่งรายการ กรุณารอสักครู่").waitFor();
  assert.equal(await field(0, "lot").inputValue(), "PC-2");
  // The page keeps the form open until its lists are fresh. The delivery is stored by
  // then, so closing the form must not call it unsaved.
  const lists = "**/api/v1/purchases?*", refreshed = await hold(page, lists), refreshing = page.waitForRequest(lists);
  answered();
  await refreshing;
  assert.deepEqual(await stored(app, "V6"), [{ lot: "PC-2", quantity: "400" }]);
  assert.equal(await form.count(), 1);
  await button(detail, "ปิด").tap();
  await detail.waitFor({ state: "hidden" });
  assert.equal(await review.count(), 0);
  refreshed();
  assert.deepEqual(problems, []);
  await close();
  console.log("PASS a form says why it stays open, and closes without a question once it is stored");
}

async function late(app) {
  const phone = await app.phone("receiver", MODULE, { clock: true }), { page, frame, close } = phone;
  const { detail, form, review, field, fill, submit } = await delivery(phone, "V7");
  await button(detail, BATCH).tap();
  await fill(0, "8850002", "1", "PD-1", "2028-11-30");
  await submit();
  await button(review, CONFIRM).waitFor();
  await page.clock.fastForward(91000);
  await review.waitFor({ state: "hidden" });
  await frame.getByText(/หมดเวลาตรวจทาน/).waitFor();
  assert.deepEqual(
    [await field(0, "lot").inputValue(), await form.getByRole("checkbox").isChecked(), await stored(app, "V7")],
    ["PD-1", true, []],
  );
  await close();
  console.log("PASS a review left open keeps the delivery and stores nothing");
}

async function main() {
  formats();
  const app = await start();
  try {
    const admin = await prepare(app);
    await Promise.all([batch(app), oneByOne(app), branchBuyer(app), keeper(app).then(() => late(app))]);
    await quota(80);
    await sendBack(app, admin);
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
