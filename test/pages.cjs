// What lists and reviews show when names are archived, ambiguous, slow or refused. A
// made-up API answers here, because the real one cannot be told to fail like this.
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");
const { mock } = require("node:test");
const { buildSync } = require("../../frontend/node_modules/esbuild");

const bundle = buildSync({
  entryPoints: [path.join(__dirname, "../pages.ts")],
  bundle: true, format: "cjs", platform: "node", write: false,
});
const compiled = new Module("pages");
compiled._compile(bundle.outputFiles[0].text, "pages.cjs");
const { createPages } = compiled.exports;

const id = (number) => "00000000-0000-4000-8000-" + String(number).padStart(12, "0");
const DEPOT = id(1), SOLD = id(2), GONE = id(3), TWIN = id(4), LOT = id(5), GONE_LOT = id(6), TWIN_LOT = id(7);
const TAB = { limit: 100, offset: 0 };
const refusal = (status) => Object.assign(Error("refused " + status), { status });
const never = () => new Promise(() => {});
const later = { expires_on: "2029-01-31", on_hand: "5.000000", reserved: "0.000000", available: "5.000000" };
const ANSWERS = {
  "workspace/units": () => [
    { id: id(20), product_id: SOLD, name: "ยาขายอยู่", unit: "เม็ด", factor: "1.000000" },
    { id: id(21), product_id: TWIN, name: "ยาสองหน่วย", unit: "ชิ้น", factor: "1.000000" },
    { id: id(22), product_id: TWIN, name: "ยาสองหน่วย", unit: "แคปซูล", factor: "1.000000" },
  ],
  // The units leave out archived products, and do not tell which unit is the base.
  "products/detail": ({ id }) => ({
    product: id === GONE ? { name: "ยาเลิกขาย", base_unit: "ขวด" } : { name: "ยาสองหน่วย", base_unit: "แคปซูล" },
  }),
  warehouses: () => [{ id: DEPOT, code: "W0", central: true }],
  batches: () => [
    { id: LOT, product_id: SOLD, lot: "A-1", expires_on: "2029-01-31" },
    { id: GONE_LOT, product_id: GONE, lot: "G-1", expires_on: "2029-01-31" },
    { id: TWIN_LOT, product_id: TWIN, lot: "T-1", expires_on: "2029-01-31" },
  ],
  "inventory/balances": () => [], // What the API says about the central warehouse.
  "reports/expiry": () => [
    { warehouse_id: DEPOT, batch_id: LOT, product_id: SOLD, ...later },
    { warehouse_id: DEPOT, batch_id: GONE_LOT, product_id: GONE, ...later },
    { warehouse_id: DEPOT, batch_id: TWIN_LOT, product_id: TWIN, ...later },
  ],
};
/** Answers like the API: every row that holds the words anywhere, the newest first. */
const table = (...rows) => ({ q = "", limit = 200, offset = 0 } = {}) =>
  rows.filter((row) => JSON.stringify(row).toLowerCase().includes(q.toLowerCase())).slice(offset, offset + limit);
/** The pages of an account with these scopes, and the requests that they send. */
function open(answers = {}, scopes = ["read", "inventory", "central", "report"]) {
  const asked = [];
  const get = async (path, data) => {
    asked.push([path, data]);
    return { ...ANSWERS, ...answers }[path](data);
  };
  const pages = createPages({ get, can: (scope) => scopes.includes(scope), employee: "", user: "", branches: [] });
  return { pages, asked: (path) => asked.filter(([sent]) => sent === path).map(([, data]) => data) };
}
/** Runs into every time limit without waiting for it. */
async function impatient(task) {
  mock.timers.enable({ apis: ["setTimeout"] });
  let result;
  task.then((value) => (result = value));
  for (let seconds = 0; !result && seconds < 60; seconds++) {
    await new Promise(setImmediate);
    mock.timers.tick(1000);
  }
  mock.timers.reset();
  assert.ok(result, "gave no answer within a minute");
  return result;
}

async function archivedAndAmbiguous() {
  const { pages, asked } = open();
  const central = () => pages.read("inventory/balances", { warehouse_id: DEPOT });
  assert.deepEqual(
    (await central()).map((row) => [row.name, row.on_hand]),
    [["ยาขายอยู่ · LOT A-1", "5 เม็ด"], ["ยาสองหน่วย · LOT T-1", "5 แคปซูล"], ["ยาเลิกขาย · LOT G-1", "5 ขวด"]],
  );
  await central();
  assert.equal(asked("products/detail").length, 2, "the register is asked once for each of them");
  const recall = await pages.review("inventory/recall", { batch_id: GONE_LOT, reference: "R", reason: "R" }, false);
  assert.equal(recall.lines[0].name, "ยาเลิกขาย");
  console.log("PASS archived products keep their name, and amounts their real unit");
}

async function slowNames() {
  const rows = await impatient(open({ batches: never }).pages.read("inventory/balances", { warehouse_id: DEPOT }));
  assert.deepEqual(rows.map((row) => row.name), ["ยาขายอยู่", "ยาสองหน่วย", "ยาเลิกขาย"].map((name) => name + " · LOT 00000000"));
  const refused = () => Promise.reject(refusal(429));
  const plain = await open({ batches: refused, "workspace/units": refused, "products/detail": refused })
    .pages.read("inventory/balances", { warehouse_id: DEPOT });
  assert.equal(plain[0].on_hand, "5 หน่วยฐาน");
  console.log("PASS the central stock is listed without its names when they are slow or refused");
}

async function reports() {
  const failing = () => Promise.reject(refusal(500));
  const low = { product_id: SOLD, warehouse_id: DEPOT, minimum: "10", available: "5" };
  const { pages } = open({
    "reports/low-stock": () => [low], warehouses: failing, batches: failing, "workspace/units": failing, "products/detail": failing,
  });
  // The headings of the table and of the file come from the first row.
  const first = async (path) => JSON.parse(JSON.stringify(await pages.read(path, TAB)))[0];
  assert.deepEqual(await first("reports/low-stock"), { name: SOLD, warehouse_id: DEPOT, minimum: "10", available: "5", base_unit: "" });
  const expiring = await first("reports/expiry");
  assert.deepEqual([expiring.name, expiring.warehouse_id, expiring.base_unit], [SOLD + " · " + LOT, DEPOT, ""]);
  console.log("PASS a report without names keeps whole ids and all of its columns");
}

async function receipts() {
  const ORDER = id(30), SUPPLIER = id(31), number = "abcdef12-0000-4000-8000-000000000000";
  const row = { product_id: SOLD, purchase_id: ORDER, warehouse_id: DEPOT, quantity: "5", cost: "1" };
  const answers = {
    "purchases/receipts": () => [
      { ...row, id: id(40), batch_id: LOT, receipt_id: id(50) },
      { ...row, id: id(41), batch_id: TWIN_LOT, receipt_id: id(51) },
    ],
    // Only goods that were received as a batch have a document.
    "purchases/receipt-document": ({ id: receipt }) =>
      receipt === id(50) ? { items: [{ id: id(40), lot: "A-1", expires_on: "2029-01-31" }] } : Promise.reject(refusal(404)),
    purchases: () => [{ id: ORDER, number, supplier_id: SUPPLIER, warehouse_id: DEPOT }],
    suppliers: () => [{ id: SUPPLIER, code: "V1", name: "ผู้ขาย" }],
    workspace: () => ({ warehouses: ANSWERS.warehouses() }),
  };
  const buyer = open(answers, ["read", "purchase"]);
  const history = () => buyer.pages.read("purchases/receipts", TAB);
  const names = ["ยาขายอยู่ · LOT A-1", "ยาขายอยู่ · ไม่มีสิทธิ์ดู LOT"];
  assert.deepEqual((await history()).map((item) => item.name), names);
  assert.deepEqual((await history()).map((item) => item.name), names);
  assert.equal(buyer.asked("purchases/receipt-document").length, 2, "a missing document is not asked for again");

  let failures = 1;
  const { "purchases/receipt-document": document } = answers;
  const unlucky = open({
    ...answers, "purchases/receipt-document": (data) => (failures-- > 0 ? Promise.reject(Error("offline")) : document(data)),
  }, ["read", "purchase"]);
  assert.equal((await unlucky.pages.read("purchases/receipts", TAB))[0].name, names[1]);
  assert.equal((await unlucky.pages.read("purchases/receipts", TAB))[0].name, names[0], "a lost request is sent again");

  // The number may as well come from a paper, before the app has seen that order.
  const paper = open(answers, ["read", "purchase"]);
  await paper.pages.read("purchases/receipts", { ...TAB, q: number });
  assert.equal(paper.asked("purchases/receipts")[0].q, ORDER);
  const offline = open({ ...answers, purchases: () => Promise.reject(Error("offline")) }, ["read", "purchase"]);
  await offline.pages.read("purchases/receipts", { ...TAB, q: number });
  assert.equal(offline.asked("purchases/receipts")[0].q, number);

  // The card shows the start of the order number, while the API searches the rows.
  assert.equal((await history())[0]["เลขที่ใบสั่งซื้อ"], "abcdef12");
  for (const [words, sent] of [["ABCDEF12", ORDER], [number, ORDER], ["abcdef", "abcdef"], ["A-1", "A-1"], ["ffffffff", "ffffffff"]]) {
    await buyer.pages.read("purchases/receipts", { ...TAB, q: words });
    assert.equal(buyer.asked("purchases/receipts").at(-1).q, sent);
  }

  const keeper = open({ ...answers, batches: () => Promise.reject(refusal(500)) }, ["read", "purchase", "inventory"]);
  assert.equal((await keeper.pages.read("purchases/receipts", TAB))[0].name, "ยาขายอยู่ · ยังโหลด LOT ไม่ได้ (00000000)");
  console.log("PASS the receiving history tells why a lot is missing, and is found by its order number");
}

async function mentions() {
  const WANTED = id(30), SUPPLIER = id(31), number = "abcdef12-0000-4000-8000-000000000000";
  const order = { warehouse_id: DEPOT, total: "5.00" };
  const answers = {
    // People type what they like into a document number or a lot, also the id of another row.
    purchases: table(
      { ...order, id: id(32), number: id(33), supplier_id: id(34), document_number: WANTED + " " + number },
      { ...order, id: WANTED, number, supplier_id: SUPPLIER },
    ),
    "purchases/lines": () => [{ unit_id: id(20), quantity: "1", unit_price: "5.00" }],
    "purchases/receipts": () => [],
    suppliers: () => [{ id: SUPPLIER, code: "V1", name: "ผู้ขาย" }],
    batches: table(
      { id: id(99), product_id: TWIN, lot: LOT },
      ...Array.from({ length: 100 }, (_, index) => ({ id: id(100 + index), product_id: TWIN, lot: "N-" + index })),
      { id: LOT, product_id: SOLD, lot: "A-1", expires_on: "2029-01-31" },
    ),
  };
  const approval = await open(answers).pages.review("purchases/approve", { id: WANTED }, false);
  assert.deepEqual(approval.facts[0], ["ผู้จำหน่าย", "V1 · ผู้ขาย"]);
  const recall = await open(answers).pages.review("inventory/recall", { batch_id: LOT, reference: "R", reason: "R" }, false);
  assert.equal(recall.lines[0].name, "ยาขายอยู่");
  const history = open(answers);
  await history.pages.read("purchases/receipts", { ...TAB, q: number });
  assert.equal(history.asked("purchases/receipts")[0].q, WANTED);
  console.log("PASS an order or a lot is found although a newer one mentions it");
}

async function dispensing() {
  const BILL = id(60), ITEM = id(61), BOX = id(23), number = "abcdef12-0000-4000-8000-000000000000";
  const sale = { id: BILL, number, status: "suspended", created_at: "2026-12-29T11:30:00Z" };
  const item = { id: ITEM, product_id: SOLD, unit_id: BOX, name: "ยาขายอยู่", quantity: "3.000000", factor: "100.000000" };
  const { pages } = open({
    "workspace/units": () => [
      ...ANSWERS["workspace/units"](),
      { id: BOX, product_id: SOLD, name: "ยาขายอยู่", unit: "กล่อง 10 แผง", factor: "100.000000" },
    ],
    "pos/receipt": () => ({ sale, items: [{ ...item, id: id(62), quantity: "1.000000" }, item] }),
  });
  const approve = (data, again = false) => pages.review("medicine/approve", { item_id: ITEM, ...data }, again);
  await assert.rejects(approve(), /เปิดบิล/, "nothing is approved without its bill");
  await pages.read("pos/receipt", { sale_id: BILL }); // The page opens the bill first.
  const { facts, lines } = await approve({ prescription_ref: "RX-1" });
  assert.deepEqual(lines, [{ name: "ยาขายอยู่", detail: ["3 × กล่อง 10 แผง (100 หน่วยฐาน)"], amount: "300 เม็ด" }]);
  assert.deepEqual(facts.slice(0, 3), [
    ["เลขที่บิล", "abcdef12"], ["พักบิลเมื่อ", "29 ธ.ค. 2569 18:30"], ["เลขอ้างอิงใบสั่งยา", "RX-1"],
  ]);
  assert.deepEqual((await approve()).facts[2], ["เลขอ้างอิงใบสั่งยา", "ไม่ได้ใส่"]);
  sale.status = "posted"; // Sold on another screen meanwhile.
  await assert.rejects(approve(), /ขายไปแล้ว/);
  const second = await approve({}, true); // The first try may have been stored before that.
  assert.equal(second.facts.at(-1)[0], "ส่งซ้ำ");
  console.log("PASS medicine is reviewed with its pack, amount and bill before it is approved");
}

async function longLists() {
  const page = [[SOLD, "ยาขายอยู่ · SKU1"]];
  assert.deepEqual(await open().pages.allChoices(page), { choices: [...page, [TWIN, "ยาสองหน่วย"]], rest: undefined });
  const offline = open({ "workspace/units": () => Promise.reject(Error("offline")) }).pages;
  assert.deepEqual(await offline.allChoices(page), { choices: page, rest: "missing" });
  const suppliers = Array.from({ length: 500 }, (_, index) => [id(1000 + index), "V" + index]);
  assert.equal((await open().pages.allChoices(suppliers)).rest, "missing", "a full page was cut");
  assert.equal((await open().pages.allChoices(suppliers.slice(1))).rest, undefined);
  console.log("PASS a list of products is completed, and a list that was cut says so");
}

async function main() {
  for (const task of [archivedAndAmbiguous, slowNames, reports, receipts, mentions, dispensing, longLists]) await task();
}
main().catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
