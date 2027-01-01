// Stock on a phone: the built-in warehouse role in its own branch, and the head of
// the central warehouse. No built-in role may do the work of the second one. At the end,
// the built-in pharmacist approves medicine in a parked bill.
const assert = require("node:assert/strict");
const { createNames, thaiTime } = require("../names.ts");
const { start, button, doubleTap, enterBarcode, hold, includesAll, loseFirstAnswer, quota, UUID } = require("./app.cjs");

const MODULE = "คลังสินค้า";
const PARA = "พาราเซตามอล 500 มิลลิกรัม ชนิดเม็ดเคลือบฟิล์ม (ยาสามัญประจำบ้าน)";
const AMOX = "อะม็อกซีซิลลิน 500 มิลลิกรัม แคปซูล";
const CENTRAL = "W0 · คลังกลาง", BRANCH = "W1 · สาขาจำลอง 1";
const EDIT = "กลับไปแก้ไข", LOST = /ยังยืนยันผลไม่ได้/;
const DAY_MS = 86400000;
/** A moment the way a date and time field holds it, on this computer. */
const localTime = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
// The API refuses lots and reservations that are over, so these move with today.
const SOON = new Date(Date.now() + 30 * DAY_MS).toISOString().slice(0, 10); // The expiry report looks 90 days ahead.
const UNTIL = localTime(Date.now() + 17 * DAY_MS), UNTIL_SHOWN = thaiTime(new Date(UNTIL).toISOString());

async function prepare(app) {
  const id = async (table, code) => (await app.rows(`select id from ${table} where code=$1`, code))[0].id;
  const branch = await id("branches", "B1"), warehouse_id = await id("warehouses", "W0");
  const admin = { token: await app.signIn("demo-1"), branch };
  const { id: role_id } = await app.api("admin/roles", { code: "centralhead" }, admin);
  for (const scope of ["read", "inventory", "central", "transfer", "approve", "pharmacy"])
    await app.api("admin/grant", { role_id, permission_id: await id("permissions", scope) }, admin);
  for (const [subject, staff_no, name, role, license_ref] of [
    ["head", "E91", "สมศักดิ์ หัวหน้าคลังกลาง", role_id],
    ["clerk", "E92", "สมพร พนักงานคลัง", await id("roles", "warehouse")],
    ["pharmacist", "E93", "สมใจ เภสัชกร", await id("roles", "pharmacist"), "TEST-1"],
  ])
    await app.api(
      "admin/users", { subject, password: app.password, role_id: role, staff_no, name, branch_id: branch, license_ref }, admin,
    );
  const [{ id: category_id }] = await app.rows("select id from product_categories limit 1");
  const supplier_id = await id("suppliers", "V3");
  for (const [name, sku, base_unit, unit, factor, barcode, lots] of [
    // The same lot delivered twice stays apart in the system, not on the shelf.
    [PARA, "TH-1", "เม็ด", "กล่อง 10 แผง", "100", "8850001", [["PA-1", "2028-03-31", "300"], ["TW-1", "2028-11-30", "100"], ["TW-1", "2028-11-30", "150"]]],
    [AMOX, "TH-2", "แคปซูล", "กล่อง 50 แผง", "500", "8850002", [["AM-1", SOON, "1000"], ["AM-2", "2028-05-31", "500"]]],
  ]) {
    const { id: product_id } = await app.api("products", { sku, name, base_unit, category_id }, admin);
    const { id: unit_id } = await app.api("units", { product_id, unit, factor }, admin);
    await app.api("products/link-barcode", { barcode, product_id, unit_id }, admin);
    const items = [{ unit_id, quantity: "20", unit_price: "100" }];
    const order = await app.api("purchases", { supplier_id, warehouse_id, items }, admin);
    await app.api("purchases/approve", { id: order.id }, admin);
    const [{ id: line_id }] = await app.rows("select id from purchase_order_items where purchase_id=$1", order.id);
    for (const [lot, expires_on, quantity] of lots)
      await app.api("purchases/receive", { line_id, lot, expires_on, quantity }, admin);
    await app.api("reorder", { warehouse_id, product_id, minimum: "5000", target: "10000" }, admin);
  }
  // Lots of the past, so that there are more than a form loads.
  await app.rows(
    `insert into inventory_batches(org_id,product_id,lot,expires_on,cost,created_at)
      select org_id, id, case n when 0 then 'OLDEST' else 'OLD-' || n end, '2029-12-31', 1,
        now() - case n when 0 then interval '2 years' else interval '1 year' end
      from products, generate_series(0,500) n where sku='TH-1'`,
  );
  return admin;
}

/** On hand per lot in one warehouse, for the lots whose number starts like this. */
const onHand = async (app, warehouse, lots) =>
  Object.fromEntries(
    (
      await app.rows(
        `select b.lot, trim_scale(sum(i.on_hand))::text quantity from inventory_balances i
          join inventory_batches b on b.id=i.batch_id join warehouses w on w.id=i.warehouse_id
          where w.code=$1 and b.lot like $2 group by b.lot`,
        warehouse, lots + "%",
      )
    ).map((row) => [row.lot, row.quantity]),
  );

/** The stock module on one phone, with the steps that every task repeats. */
async function open(app, subject, { module = MODULE, ...options } = {}) {
  const phone = await app.phone(subject, module, options), { page, frame } = phone;
  const cards = frame.locator(".scroll tbody tr"), card = (text) => cards.filter({ hasText: text }).first();
  const form = frame.getByRole("dialog"), review = page.getByRole("dialog");
  const tab = (name) => button(frame, name).first().tap();
  const field = (name) => form.locator(`[name="${name}"]`);
  const act = async (text, action, values = {}) => {
    await button(card(text), action).tap();
    await form.waitFor();
    for (const [name, value] of Object.entries(values))
      await (name === "direction" ? field(name).selectOption({ label: value }) : field(name).fill(value));
  };
  const submit = () => button(form, "ยืนยัน").tap();
  const refused = async (message) => {
    await submit();
    await frame.getByText(message, { exact: true }).waitFor();
  };
  /** Reads the review and answers it. */
  const answer = async (choice, expected = []) => {
    await button(review, choice).waitFor();
    includesAll(await review.innerText(), expected);
    await doubleTap(page, button(review, choice));
    await review.waitFor({ state: "hidden" });
  };
  const done = () => form.waitFor({ state: "hidden" });
  /** Leaves a form that holds work. Its button is next to the one that saves. */
  const discard = async () => {
    await button(form, "ยกเลิก").tap();
    await button(review, "ปิดโดยไม่บันทึก").tap();
    await done();
  };
  const warehouse = (label) => frame.getByLabel("คลัง", { exact: true }).selectOption({ label });
  return { ...phone, cards, card, form, review, tab, field, act, submit, refused, answer, done, discard, warehouse };
}

async function central(app, admin) {
  const {
    page, frame, problems, cards, card, form, tab, field, act, submit, refused, answer, done, discard, warehouse, close,
  } = await open(app, "head");
  await warehouse(CENTRAL);
  await card("LOT PA-1").waitFor();
  const [{ stocked }] = await app.rows(
    "select count(*)::int stocked from inventory_balances i join warehouses w on w.id=i.warehouse_id where w.code='W0' and i.on_hand>0",
  );
  assert.equal(await cards.count(), stocked, "every lot in the central warehouse is listed");
  includesAll(await card("LOT PA-1").innerText(), [PARA + " · LOT PA-1", "300 เม็ด", "31 มี.ค. 2571 (ค.ศ. 2028)"]);
  assert.doesNotMatch(await frame.locator(".scroll").innerText(), UUID);
  await button(frame, "สแกนตรวจสต็อก").tap();
  await enterBarcode(page, "8850001");
  await cards.nth(3).waitFor({ state: "hidden" }); // The full list goes first,
  await cards.nth(2).waitFor(); // then the lots of the product arrive.
  assert.equal(await cards.count(), 3);
  console.log("PASS central stock is listed in full and can be narrowed by a scan");

  const sent = await loseFirstAnswer(page, "inventory/adjust");
  await act("LOT PA-1", "ปรับ", { quantity: "30", reason: "แผงแตก" });
  await submit();
  // The form starts as "เพิ่ม", and here somebody forgot to change it.
  await answer(EDIT, ["ตรวจก่อนเพิ่มยอด", CENTRAL, "300 เม็ด → 330 เม็ด", PARA, "LOT PA-1", "+30 เม็ด"]);
  await field("direction").selectOption({ label: "ลด" });
  await field("quantity").fill("301");
  await refused("ลดได้ไม่เกิน 300 เม็ด");
  await field("quantity").fill("30");
  await submit();
  await answer("ลดยอด", ["300 เม็ด → 270 เม็ด", "−30 เม็ด", "เท่ากับ 0.3 × กล่อง 10 แผง (100 หน่วยฐาน)"]);
  await frame.getByText(LOST).waitFor();
  await submit();
  await answer("ลดยอด", ["ส่งซ้ำ"]);
  await done();
  assert.equal(new Set(sent).size, 1);
  assert.deepEqual(await onHand(app, "W0", "PA-"), { "PA-1": "270" });
  console.log("PASS an adjustment shows its direction and is stored once after a lost answer");

  await act("LOT TW-1", "นับ", { counted: "250" });
  await submit();
  await answer(EDIT, ["⚠ LOT นี้รับเข้า 2 รอบ", "ในคลังมีรวม 250 เม็ด"]);
  await discard();
  await act("LOT PA-1", "นับ", { counted: "265" });
  await submit();
  await answer("บันทึกผลนับ", ["270 เม็ด", "−5 เม็ด", "265 เม็ด", "ยังไม่เปลี่ยนจนกว่าจะอนุมัติส่วนต่าง"]);
  await done();
  assert.deepEqual(await onHand(app, "W0", "PA-"), { "PA-1": "270" });
  await tab("ผลตรวจนับ");
  await card("LOT PA-1").waitFor();
  await act("LOT PA-1", "อนุมัติส่วนต่าง", { reason: "นับซ้ำแล้ว" });
  await submit();
  await answer("ปรับยอดตามที่นับ", [PARA, "LOT PA-1", CENTRAL, "270 เม็ด → 265 เม็ด", "−5 เม็ด", "นับซ้ำแล้ว"]);
  await done();
  assert.deepEqual(await onHand(app, "W0", "PA-"), { "PA-1": "265" });
  console.log("PASS a count names the lot, warns about its other deliveries and is approved by amount");

  await tab("ยอดคงเหลือ");
  await warehouse(CENTRAL);
  await frame.getByLabel("ค้นหารายการ").fill("สินค้าสมมติ 4 ");
  await card("สินค้าสมมติ 4 · LOT L1").waitFor();
  const [{ expired }] = await app.rows(
    "select trim_scale(i.on_hand)::text expired from inventory_balances i join inventory_batches b on b.id=i.batch_id join products p on p.id=b.product_id join warehouses w on w.id=i.warehouse_id where w.code='W0' and p.sku='SKU4' and b.lot='L1' and b.expires_on<now()",
  );
  await act("สินค้าสมมติ 4 · LOT L1", "จอง", { quantity: "1", expires_at: UNTIL });
  await refused("จองได้ไม่เกิน 0 each");
  await discard();
  await act("สินค้าสมมติ 4 · LOT L1", "ปรับ", { direction: "ลด", quantity: expired, reason: "หมดอายุ" });
  await submit();
  await answer("ลดยอด", [expired + " each → 0 each"]);
  await done();
  console.log("PASS an expired lot cannot be reserved but can be written off");

  // Medicine that a customer brings back is kept apart until it is destroyed.
  const [sold] = await app.rows(
    `select w.id warehouse_id, u.id unit_id from warehouses w, product_units u join products p on p.id=u.product_id
      where w.code='W1' and p.name='สินค้าสมมติ 1' and u.factor=1`,
  );
  const { id: sale_id } = await app.api(
    "pos/sales", { warehouse_id: sold.warehouse_id, items: [{ unit_id: sold.unit_id, quantity: "2" }] }, admin,
  );
  await app.api("pos/returns", { sale_id }, admin);
  await tab("ยากักแยก");
  await act("สินค้าสมมติ 1 · LOT L1", "บันทึกการกำจัด", { reason: "เผาทำลาย" });
  await submit();
  await answer("บันทึกการกำจัด", [BRANCH, "สินค้าสมมติ 1", "LOT L1", "2 หน่วยฐาน", "เผาทำลาย"]);
  await done();
  await card("เผาทำลาย").waitFor();
  assert.equal(await button(card("เผาทำลาย"), "บันทึกการกำจัด").count(), 0);
  console.log("PASS quarantined goods are named before they are destroyed");

  // Stock cards hide the id of the lot. This list has nothing else to tell it.
  const products = await app.phone("head", "สินค้าและยา");
  await button(products.frame, "บันทึกการจ่ายยา").first().tap();
  await products.frame.locator('td[data-label="ล็อต"]').first().waitFor();
  await products.close();
  console.log("PASS the lot of dispensed medicine stays visible");

  for (const name of await frame.locator(".tabs button").allInnerTexts()) {
    await tab(name);
    await frame.getByText("กำลังโหลด…", { exact: true }).first().waitFor({ state: "hidden" });
    await page.waitForTimeout(400);
    assert.doesNotMatch(await frame.locator("section.panel").innerText(), UUID, name);
    // The names of the fields are drawn by the style sheet, so they are not in the text.
    assert.equal(await frame.locator('td[data-label="มูลค่า"]').count(), 0, name + ": the value needs the report scope");
  }
  await tab("ล็อตสินค้า");
  await frame.getByLabel("ค้นหารายการ").fill("PA-1");
  await cards.nth(1).waitFor({ state: "hidden" });
  await act("LOT PA-1", "เรียกคืน", { reference: "RC-1", reason: "ผู้ผลิตแจ้ง" });
  await submit();
  await answer("เรียกคืน LOT นี้", [PARA, "LOT PA-1", "RC-1", "ยกเลิกการเรียกคืนไม่ได้"]);
  await done();
  assert.deepEqual(
    await app.rows("select b.lot, r.reference from product_recalls r join product_recall_batches x on x.recall_id=r.id join inventory_batches b on b.id=x.batch_id where r.reference='RC-1'"),
    [{ lot: "PA-1", reference: "RC-1" }],
  );
  await button(card("LOT PA-1"), "รายละเอียด").tap();
  await form.getByText("ปรับยอด").first().waitFor();
  includesAll(await form.locator(".scroll").innerText(), ["รับเข้า", "+300 เม็ด", "ปรับยอด", "−30 เม็ด", "−5 เม็ด", CENTRAL]);
  assert.deepEqual(problems, []);
  await close();
  console.log("PASS a recall names the lot, no list shows ids, and the history of a lot reads as a story");
}

async function transfers(app) {
  const clerk = await open(app, "clerk");
  await clerk.tab("ใบขอเบิก");
  await button(clerk.frame, "เพิ่มใบขอเบิก").tap();
  await clerk.form.getByLabel("คลัง", { exact: true }).selectOption({ label: "W1" });
  // The page has loaded neither of them. The first choice must not stand in the
  // way of the second.
  for (const [words, name] of [["พารา", PARA], ["อะม็อก", AMOX]]) {
    const product = clerk.form.getByLabel("สินค้า", { exact: true });
    await product.tap();
    await clerk.review.getByRole("textbox").fill(words);
    await clerk.review.getByRole("button").nth(1).tap();
    await clerk.review.waitFor({ state: "hidden" });
    await product.locator("option:checked", { hasText: name }).waitFor({ state: "attached" });
  }
  await clerk.field("quantity").fill("1200");
  await clerk.field("reason").fill("ชั้นวางใกล้หมด");
  await clerk.submit();
  await clerk.answer("ส่งใบขอเบิก", [BRANCH, AMOX, "1,200 แคปซูล", "เท่ากับ 2.4 × กล่อง 50 แผง (500 หน่วยฐาน)"]);
  await clerk.done();
  assert.deepEqual(clerk.problems, []);
  await clerk.close();

  const { page, frame, problems, card, form, review, tab, field, act, submit, refused, answer, done, discard, close } = await open(app, "head");
  await tab("ใบขอเบิก");
  await card(AMOX).waitFor();
  await button(frame, "เพิ่มใบขอเบิก").tap();
  await form.getByLabel("คลัง", { exact: true }).selectOption({ label: "W0" });
  await form.getByLabel("สินค้า", { exact: true }).selectOption({ index: 1 });
  await field("quantity").fill("1");
  await field("reason").fill("เติมคลัง");
  await refused("ขอเบิกได้เฉพาะเข้าคลังของสาขาที่เลือกอยู่");
  await discard();
  await act(AMOX, "ปฏิเสธ");
  assert.equal(await field("reason").inputValue(), "", "the request's own reason is not offered");
  await button(form, "ยกเลิก").tap();
  await act(AMOX, "สร้างใบโอน");
  await submit();
  await answer("สร้างใบโอน", [CENTRAL, BRANCH, AMOX, "1,200 แคปซูล", "ชั้นวางใกล้หมด"]);
  await done();
  const route = CENTRAL + " → " + BRANCH;
  await tab("โอนสินค้า");
  await act(route, "อนุมัติโอน");
  await submit();
  await answer("อนุมัติโอน", [CENTRAL, BRANCH, "LOT AM-1", "1,000 แคปซูล", "LOT AM-2", "200 แคปซูล", "ตัดสต็อกต้นทางทันที"]);
  await done();
  assert.deepEqual(await onHand(app, "W0", "AM-"), { "AM-1": "0", "AM-2": "300" });

  const parcel = async (lot, action, values) => {
    await button(card(route), "รายละเอียด").tap();
    await button(form.locator(".row").filter({ hasText: lot }), action).tap();
    for (const [name, value] of Object.entries(values)) await field(name).fill(value);
  };
  const sent = await loseFirstAnswer(page, "transfers/receive");
  await parcel("AM-1", "รับบางส่วน", { quantity: "1001" });
  await refused("ค้างรับอยู่ 1,000 แคปซูล");
  // All of it, so that nothing is left when the lost request is repeated.
  await field("quantity").fill("1000");
  await submit();
  await answer("รับเข้าคลัง", [AMOX, "LOT AM-1", "1,000 แคปซูล", BRANCH]);
  await frame.getByText(LOST).waitFor();
  await submit();
  await answer("รับเข้าคลัง", ["ส่งซ้ำ", "LOT AM-1", "1,000 แคปซูล"]);
  await done();
  assert.equal(new Set(sent).size, 1);
  await parcel("AM-2", "บันทึกสูญหาย", { quantity: "5", reason: "กล่องแตก" });
  await submit();
  await answer("บันทึกสูญหาย", [AMOX, "LOT AM-2", "−5 แคปซูล", "กล่องแตก"]);
  await done();
  await frame.getByText(LOST).waitFor({ state: "hidden" });
  await loseFirstAnswer(page, "transfers/receive");
  await act(route, "รับโอน");
  await submit();
  await answer("รับเข้าคลัง", ["LOT AM-2", "195 แคปซูล"]);
  await frame.getByText(LOST).waitFor();
  await submit();
  await button(review, "รับเข้าคลัง").waitFor();
  assert.doesNotMatch(await review.innerText(), /LOT/, "nothing is left, so no amount can be named");
  await answer("รับเข้าคลัง", ["ส่งซ้ำ", "ไม่เหลือแล้ว รอบก่อนน่าจะบันทึกสำเร็จ"]);
  await done();
  assert.deepEqual(await onHand(app, "W1", "AM-"), { "AM-1": "1000", "AM-2": "195" });
  console.log("PASS a request becomes a transfer, received in parts, with a loss, and every step names the goods");

  await button(frame, "เพิ่มโอนสินค้า").tap();
  const place = (name) => form.getByLabel(name, { exact: true });
  await place("ต้นทาง").selectOption({ label: "W0" });
  await place("ปลายทาง").selectOption({ label: "W0" });
  const pick = async (index, words) => {
    await place("ล็อต").nth(index).tap();
    await review.getByRole("textbox").fill(words);
    await review.getByRole("button").nth(1).tap();
    await review.waitFor({ state: "hidden" });
  };
  await place("ล็อต").first().tap();
  await review.getByRole("textbox").fill("OLDEST");
  await review.getByText("ไม่พบรายการที่ตรงกับคำค้น").waitFor();
  await review.getByText(/^โหลดมาได้ 500 รายการ ยังมีมากกว่านี้/).waitFor();
  await button(review, "ปิด").tap();
  await review.waitFor({ state: "hidden" });
  const finder = form.getByPlaceholder("ค้นหาล็อต").first();
  await finder.fill("OLDEST");
  await place("ล็อต").first().locator("option", { hasText: "OLDEST" }).waitFor({ state: "attached" });
  await finder.fill("");
  await pick(0, "อะม็อก AM-2");
  assert.equal(await place("ล็อต").first().evaluate((select) => select.selectedOptions[0].text), AMOX + " · AM-2 · 2028-05-31");
  await field("quantity").fill("100");
  await button(form, "+ เพิ่มล็อตเพิ่มเติม").tap(); // Stays empty but for a search.
  await form.getByPlaceholder("ค้นหาล็อต").nth(1).fill("AM");
  await button(form, "+ เพิ่มล็อตเพิ่มเติม").tap();
  await pick(2, "อะม็อก AM-1");
  await field("additional.1.quantity").fill("10");
  await refused("ต้นทางและปลายทางต้องเป็นคนละคลัง");
  await place("ปลายทาง").selectOption({ label: "W1" });
  await submit();
  await answer("สร้างใบโอน", ["LOT AM-2", "100 แคปซูล", "LOT AM-1", "⚠ ต้นทางมีพร้อมโอน 0 แคปซูล"]);
  await done();
  await act(route, "ยกเลิกใบโอน", { reason: "ผิดสาขา" });
  await submit();
  await answer("ยกเลิกใบโอน", [CENTRAL, BRANCH, "LOT AM-2", "LOT AM-1", "ผิดสาขา"]);
  await done();
  assert.deepEqual(await onHand(app, "W0", "AM-"), { "AM-1": "0", "AM-2": "300" });
  assert.deepEqual(problems, []);
  await close();
  console.log("PASS a new transfer leaves out empty lines and warns about lots that are not there");
}

/** The page holds a hundred products. The app adds the others, on a line that is slow or gone. */
async function longList(app) {
  const { page, frame, form, review, tab, close } = await open(app, "clerk", { clock: true });
  const units = "**/api/v1/workspace/units", product = form.getByLabel("สินค้า", { exact: true });
  const chosen = (name) => product.locator("option:checked", { hasText: name }).waitFor({ state: "attached" });
  const choose = async (words, name) => {
    await review.getByRole("textbox").fill(words);
    await button(review, name).tap();
    await review.waitFor({ state: "hidden" });
  };
  const forgetNames = () => page.clock.fastForward(61000); // Older ones are asked for again.
  await tab("ใบขอเบิก");
  await button(frame, "เพิ่มใบขอเบิก").tap();
  await product.locator("option").nth(100).waitFor({ state: "attached" });

  await forgetNames();
  const loaded = await hold(page, units);
  await product.tap();
  await review.getByText("กำลังโหลดรายการที่เหลือ…").waitFor();
  loaded();
  await choose("พารา", PARA);
  await chosen(PARA);
  await page.unroute(units);

  // The page cannot find the product now. That must not leave an empty list behind.
  const search = "**/api/v1/products?*q=*";
  await page.route(search, (route) => route.abort("failed"));
  await product.tap();
  await choose("อะม็อก", AMOX);
  await frame.getByText("โหลดตัวเลือกไม่ได้ ตรวจสอบสิทธิ์").waitFor();
  await page.clock.fastForward(8000);
  await frame.getByText("โหลดรายการที่เลือกไม่สำเร็จ กรุณาเลือกอีกครั้ง").waitFor();
  await page.unroute(search);
  await product.tap();
  await choose("อะม็อก", AMOX);
  await chosen(AMOX);

  await forgetNames();
  await page.route(units, (route) => route.abort("failed"));
  await product.tap();
  await review.getByText(/ยังมีมากกว่านี้/).waitFor();
  await close();
  console.log("PASS a long list opens at once, survives a failed search and says when it is not complete");
}

/** Names of old lots, of which there may be thousands. */
async function manyNames() {
  const lots = Array.from({ length: 1200 }, (_, index) => ({
    id: "00000000-0000-4000-8000-" + String(index).padStart(12, "0"), lot: "L" + index,
  }));
  const asked = [];
  const get = async (_path, { q, limit, offset = 0 }) => {
    asked.push(q ? "one" : offset);
    return q ? lots.filter((lot) => lot.id === q) : lots.slice(offset, offset + limit);
  };
  const book = createNames({ get, can: () => true, branches: [] });
  const need = (from, to) => book.need("batches", lots.slice(from, to).map((lot) => lot.id));
  await need(480, 540);
  assert.deepEqual(asked, [0, 0, 500], "the newest hundred, then pages until all names are there");
  await need(560, 620);
  assert.equal(asked.length, 3, "a page is read once");
  await need(1100, 1105);
  assert.deepEqual(asked.slice(3), Array(5).fill("one"), "a few are asked for one by one");
  assert.equal(book.lots.get(lots[1104].id).lot, "L1104");
  const { now } = Date, before = asked.length;
  Date.now = () => now() + 61000;
  await need(1000, 1060); // The pages of a minute ago may be out of date.
  Date.now = now;
  assert.deepEqual(asked.slice(before), [0, 0, 500, 1000]);
  book.forget();
  assert.equal(book.lots.size, 0);
  console.log("PASS names of many lots take a few pages and do not get old");
}

/** Renamed goods, a table for tablets, and the reports that spreadsheets read. */
async function office(app) {
  const { page, frame, close } = await app.phone("demo-1", MODULE, { width: 820, height: 1180 });
  const row = (text) => frame.locator(".scroll tbody tr").filter({ hasText: text }).first();
  const go = async (module) => {
    await button(frame, "เมนู").tap();
    await frame.getByRole("link", { name: module, exact: true }).tap();
    await frame.getByRole("heading", { name: module, exact: true }).waitFor();
  };
  await frame.getByLabel("คลัง", { exact: true }).selectOption({ label: CENTRAL });
  await row("LOT PA-1").waitFor();
  // The page puts the number in place of the id as soon as its own list of lots is there.
  await row("LOT PA-1").locator('td[data-label="ล็อต"]').getByText("PA-1", { exact: true }).waitFor();
  await button(frame, "ล็อตสินค้า").first().tap();
  await row(AMOX + " · LOT AM-1").waitFor();

  await go("สินค้าและยา");
  await frame.getByLabel("ค้นหารายการ").fill("TH-2");
  await row(AMOX).getByRole("button", { name: "แก้ไข" }).tap();
  const form = frame.getByRole("dialog"), RENAMED = "อะม็อกซี 500 (ชื่อใหม่)";
  await form.locator('[name="name"]').fill(RENAMED);
  await button(form, "ยืนยัน").tap();
  await form.waitFor({ state: "hidden" });
  await go("คลังสินค้า");
  await button(frame, "ล็อตสินค้า").first().tap();
  await row(RENAMED + " · LOT AM-1").waitFor();

  await go("รายงาน");
  const exported = async (tab, name, labels) => {
    await button(frame, tab).first().tap();
    await row(name).waitFor();
    const saved = page.waitForEvent("download");
    await button(frame, "CSV").tap();
    let csv = "";
    for await (const part of await (await saved).createReadStream()) csv += part;
    const [head, ...lines] = csv.split("\r\n").map((line) => line.slice(line.indexOf('"') + 1, -1).split('","'));
    const values = lines.find((line) => line[head.indexOf("ชื่อ")] === name);
    return labels.map((label) => values[head.indexOf(label)]);
  };
  assert.deepEqual(
    await exported("หมดอายุ", RENAMED + " · LOT AM-1", ["คงคลัง", "หน่วยฐาน", "หมดอายุ", "คลัง"]),
    ["1000.000000", "แคปซูล", SOON, BRANCH],
  );
  assert.deepEqual(
    await exported("สต็อกต่ำ", RENAMED, ["ควรสั่ง", "หน่วยฐาน", "คลัง"]),
    ["9700.000000", "แคปซูล", CENTRAL],
  );
  await close();
  console.log("PASS a new name is shown at once, and exported reports keep their numbers");
}

async function branchClerk(app) {
  assert.equal(thaiTime("2026-12-29T11:30:00.000Z"), "29 ธ.ค. 2569 18:30");
  const { frame, problems, cards, card, tab, field, act, submit, refused, answer, done, discard, close } = await open(app, "clerk");
  await card("LOT L1").waitFor();
  assert.deepEqual(await frame.getByLabel("คลัง", { exact: true }).locator("option").allInnerTexts(), [BRANCH]);
  assert.equal(await button(frame, "โอนสินค้า").count(), 0);
  await act("LOT L1", "จอง", { quantity: "10", expires_at: UNTIL });
  await refused("จองได้ไม่เกิน 9 each");
  await field("quantity").fill("4");
  // Android's picker starts at the present minute, and one tap accepts it.
  await field("expires_at").fill(localTime(Date.now()));
  await refused("หมดเวลาจองต้องอยู่หลังจากตอนนี้");
  await field("expires_at").fill(UNTIL);
  await submit();
  await answer("จอง", ["สินค้าสมมติ 1", "LOT L1", BRANCH, UNTIL_SHOWN, "5 each"]);
  await done();
  await act("LOT L1", "ปรับ", { direction: "ลด", quantity: "6", reason: "แตก" });
  await refused("ลดได้ไม่เกิน 5 each เพราะจองไว้ 4 each");
  await discard();
  await tab("การจอง");
  await card("LOT L1").waitFor();
  includesAll(await card("LOT L1").innerText(), ["4 each", UNTIL_SHOWN, BRANCH]);
  await act("LOT L1", "ปล่อยจอง");
  await submit();
  await answer("ปล่อยจอง", ["สินค้าสมมติ 1", "LOT L1", "4 each"]);
  await done();
  await cards.first().waitFor({ state: "hidden" });
  assert.deepEqual(problems, []);
  await close();
  console.log("PASS the warehouse role reserves, releases and adjusts in its own branch only");
}

/** Medicine that a cashier parked waits for the pharmacist, who cannot take an approval back. */
async function pharmacist(app, admin) {
  const [medicine] = await app.rows(
    `select w.id warehouse_id, u.id unit_id from warehouses w, product_units u join products p on p.id=u.product_id
      where w.code='W1' and p.sku='SKU1' and u.unit='each'`,
  );
  const { warehouse_id, unit_id } = medicine;
  const { number } = await app.api("pos/suspend", { warehouse_id, items: [{ unit_id, quantity: "2" }] }, admin);
  const { problems, card, form, field, submit, answer, done, close } = await open(
    app, "pharmacist", { module: "ประวัติการขาย", workspace: "ร้านยาในเครือ" },
  );
  const approvals = () =>
    app.rows(
      `select e.name, r.external_ref from pharmacist_approvals a join employees e on e.id=a.employee_id
        left join prescription_references r on r.item_id=a.item_id`,
    );
  await button(card("พักบิล"), "รายละเอียด").tap();
  await button(form, "อนุมัติ").tap();
  await field("prescription_ref").fill("RX-7");
  await submit();
  await answer("ยังไม่อนุมัติ", ["สินค้าสมมติ 1", "2 × each", "2 each", number.slice(0, 8), "RX-7", "แก้ไขหรือเพิ่มเลขใบสั่งยาภายหลังไม่ได้"]);
  assert.deepEqual(await approvals(), []);
  await submit();
  await answer("อนุมัติจ่ายยา");
  await done();
  assert.deepEqual(await approvals(), [{ name: "สมใจ เภสัชกร", external_ref: "RX-7" }]);
  assert.deepEqual(problems, []);
  await close();
  console.log("PASS a pharmacist sees the medicine, amount and bill before approving it");
}

async function main() {
  await manyNames();
  const app = await start();
  try {
    const admin = await prepare(app);
    // One after the other, and never more than the API takes in a minute.
    for (const task of [branchClerk, longList, transfers, central, office, pharmacist]) {
      await quota(140);
      await task(app, admin);
    }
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
