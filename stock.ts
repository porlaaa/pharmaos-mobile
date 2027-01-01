import type { Question } from "./Confirm";
import {
  column, isQuantity, plain, scaled, SENT_BEFORE, short, thaiDate, thaiTime, trim, unscaled, waitBriefly,
  type Access, type Fact, type List, type Lot, type Names, type Row,
} from "./names";

// Stock on a phone: names for the lists of the warehouse, and a review of every
// action that moves, holds or blocks goods. The shared forms show an id or
// nothing at all, and an adjustment always starts as "เพิ่ม".

const PLACES = 6;
const FOREVER = "9999-12-31";
const ACTIONS: Record<string, string> = {
  receive: "รับเข้า", sale: "ขาย", return: "รับคืนจากลูกค้า", vendor_return: "คืนผู้จำหน่าย",
  dispatch: "ส่งโอนออก", arrival: "รับโอนเข้า", adjust: "ปรับยอด", reserve: "จอง", release: "ปล่อยจอง",
};
type Item = { batch_id?: string; quantity?: string };

export function createStock(book: Names, { can }: Access) {
  const {
    load, need, needProducts, one, name, productName, baseUnit, person, inBase, inPacks, products, lots, depot,
  } = book;

  // Reports are saved as files, where only a whole id still leads anywhere.
  const whole = (id: string) => id;
  const expiry = (date?: string | null) => (date ? thaiDate(date) : "—");
  /** The names of lots and of the products in them. */
  async function lotNames(ids: string[]) {
    await need("batches", ids);
    await needProducts(ids.map((id) => lots.get(id)?.product_id));
  }
  const goods = (batch_id: string) => {
    const lot = lots.get(batch_id);
    return lot ? productName(lot.product_id) + " · LOT " + lot.lot : short(batch_id);
  };
  /** 10 เม็ด, for any amount of a lot. */
  const inLot = (quantity: string, batch_id: string) => inBase(quantity, lots.get(batch_id)?.product_id ?? "");
  const signed = (quantity: string, batch_id: string) =>
    (quantity.startsWith("-") ? "−" : "+") + inLot(quantity.replace("-", ""), batch_id);

  // The API shows other warehouses to the inventory scope, but balances ask for
  // `read`. So the central warehouse looks empty, even to an administrator. The
  // expiry report has the same stock, for the same account, but without the names of
  // products and lots. This is not reached any more once the API answers.
  async function shelf(data: Row): Promise<Row[]> {
    const rows: Row[] = await load("inventory/balances", data);
    if (rows.length || !can("central") || !can("inventory")) return rows;
    const stock: Row[] = await load("reports/expiry", { through: FOREVER });
    return stock.filter(
      (row) => row.warehouse_id === data.warehouse_id && (!data.product_id || row.product_id === data.product_id),
    );
  }
  async function balances(data: Row): Promise<Row[]> {
    const rows = await shelf(data);
    if (!rows.length || "lot" in rows[0]) return rows;
    await waitBriefly([need("batches", column(rows, "batch_id")), needProducts(column(rows, "product_id"))]);
    const place = new Map(Array.from(products.keys(), (id, index) => [id, index]));
    const at = (row: Row) => place.get(row.product_id) ?? place.size;
    return rows
      .sort((a, b) => at(a) - at(b)) // The report is sorted by expiry already.
      .map(({ book_value, ...row }) => ({
        ...row,
        name: productName(row.product_id),
        lot: lots.get(row.batch_id)?.lot ?? short(row.batch_id),
        ...(can("report") && { book_value }),
      }));
  }

  const byProduct = (rows: Row[]) => [
    needProducts(column(rows, "product_id")),
    need("warehouses", column(rows, "warehouse_id")),
  ];
  const byLot = (rows: Row[]) => [
    lotNames(column(rows, "batch_id")),
    need("warehouses", column(rows, "warehouse_id")),
  ];
  const people = (rows: Row[], ...keys: string[]) =>
    can("admin") ? [need("admin/employees", keys.flatMap((key) => column(rows, key)))] : [];

  // A tab asks for one page of `batches` and `warehouses`, see pages.ts. Forms and the
  // page itself ask for all of them, and look up ids in the answer.
  const lists: Record<string, List> = {
    // The actions on a balance send its warehouse and lot, so these ids stay.
    // touch.css hides the column of the lot id.
    "inventory/balances": {
      names: (rows) => [needProducts(column(rows, "product_id"))],
      show: ({ name, lot, on_hand, reserved, available, expires_on, product_id, ...row }) => ({
        name: name + " · LOT " + lot,
        on_hand: inBase(on_hand, product_id),
        available: inBase(available, product_id),
        reserved: inBase(reserved, product_id),
        "หมดอายุ": expiry(expires_on),
        ...row,
      }),
    },
    "inventory/requests": {
      names: (rows) => [...byProduct(rows), ...people(rows, "employee_id", "approved_by")],
      // Under `reason` the page would offer the request's own reason as the
      // reason for rejecting it.
      show: ({ product_id, quantity, warehouse_id, reason, employee_id, ...row }) => ({
        name: productName(product_id),
        "จำนวนที่ขอ": inBase(quantity, product_id),
        warehouse_id: name(warehouse_id),
        "เหตุผลที่ขอ": reason,
        employee_id: person(employee_id),
        ...row,
        approved_by: person(row.approved_by),
        document_id: row.document_id && short(row.document_id),
      }),
    },
    "inventory/counts": {
      names: (rows) => [...byLot(rows), ...people(rows, "approved_by")],
      show: ({ batch_id, warehouse_id, number, expected, counted, reason, approved_by, ...row }) => ({
        name: goods(batch_id),
        warehouse_id: name(warehouse_id),
        "ยอดในระบบ": inLot(expected, batch_id),
        "นับได้": inLot(counted, batch_id),
        ...row,
        approved_by: person(approved_by),
        "เหตุผลที่ปรับ": reason,
        "เลขที่ใบนับ": short(number),
      }),
    },
    "inventory/quarantine": {
      names: (rows) => [need("warehouses", column(rows, "warehouse_id"))],
      show: ({ name: medicine, lot, warehouse_id, ...row }) => ({
        name: medicine + " · LOT " + lot,
        warehouse_id: name(warehouse_id),
        ...row,
      }),
    },
    // A form puts the start of `product_id` before the lot when it does not know
    // the product, and it knows a hundred. After a scan it filters by that id.
    // Forms print `subject` too. A `name` would take the place of the lot number
    // in the table that a tablet shows.
    batches: {
      names: (rows) => [needProducts(column(rows, "product_id"))],
      show: ({ product_id, ...row }) => ({ ...row, subject: productName(product_id) }),
    },
    "batches#scan": {
      names: (rows) => [needProducts(column(rows, "product_id"))],
      show: (row) => ({ ...row, subject: productName(row.product_id) }),
    },
    "batches#tab": {
      names: (rows) => [needProducts(column(rows, "product_id"))],
      show: ({ product_id, lot, expires_on, ...row }) => ({
        name: productName(product_id) + " · LOT " + lot,
        "หมดอายุ": expiry(expires_on),
        ...row,
      }),
    },
    "inventory/trace": {
      names: (rows) => byLot(rows),
      show: ({ created_at, action, delta, held, warehouse_id, batch_id }) => ({
        created_at,
        action: ACTIONS[action] ?? action,
        delta: Number(delta) ? signed(delta, batch_id) : "—",
        held: Number(held) ? signed(held, batch_id) : "—",
        warehouse_id: name(warehouse_id),
      }),
    },
    "inventory/reservations": {
      names: byLot,
      show: ({ batch_id, warehouse_id, quantity, expires_at, ...row }) => ({
        name: goods(batch_id),
        "จำนวนที่จอง": inLot(quantity, batch_id),
        warehouse_id: name(warehouse_id),
        "จองถึง": thaiTime(expires_at),
        ...row,
      }),
    },
    transfers: {
      names: (rows) => [need("warehouses", [...column(rows, "source_id"), ...column(rows, "destination_id")])],
      show: ({ source_id, destination_id, number, ...row }) => ({
        name: name(source_id) + " → " + name(destination_id),
        ...row,
        "เลขที่ใบโอน": short(number),
      }),
    },
    "transfers/losses": {
      names: (rows) => people(rows, "employee_id"),
      show: ({ id, created_at, lot, quantity, reason, employee_id, cost, number }) => ({
        id, lot, quantity, reason, cost, created_at,
        employee_id: person(employee_id),
        "เลขที่ใบโอน": short(number),
      }),
    },
    "warehouses#tab": {
      show: ({ id, code, central, created_at }) => ({ id, name: name(id), code, central, created_at }),
    },
    reorder: {
      names: byProduct,
      show: ({ product_id, warehouse_id, minimum, target, ...row }) => ({
        name: productName(product_id),
        warehouse_id: name(warehouse_id),
        minimum: inBase(minimum, product_id),
        target: inBase(target, product_id),
        ...row,
      }),
    },
    // The report module exports these for spreadsheets. Numbers and dates stay what
    // they are, and the unit gets a column of its own. The first row has to fill it,
    // even with nothing: the headings come from there.
    "reports/low-stock": {
      names: byProduct,
      show: ({ product_id, warehouse_id, ...row }) => ({
        name: productName(product_id, whole),
        warehouse_id: name(warehouse_id, whole),
        ...row,
        base_unit: baseUnit(product_id) ?? "",
      }),
    },
    "reports/slow": {
      names: (rows) => [need("warehouses", column(rows, "warehouse_id"))],
      show: ({ name: medicine, warehouse_id, ...row }) => ({
        name: medicine,
        warehouse_id: name(warehouse_id, whole),
        ...row,
      }),
    },
    "reports/expiry": {
      names: (rows) => [...byProduct(rows), need("batches", column(rows, "batch_id"))],
      show: ({ batch_id, product_id, warehouse_id, expires_on, on_hand, book_value, ...row }) => ({
        name: productName(product_id, whole) + " · " + (lots.has(batch_id) ? "LOT " + lots.get(batch_id)!.lot : batch_id),
        expires_on,
        warehouse_id: name(warehouse_id, whole),
        on_hand,
        base_unit: baseUnit(product_id) ?? "",
        ...row,
        // Balances show the value to the report scope only.
        ...(can("report") && { book_value }),
      }),
    },
  };

  function amount(quantity: unknown) {
    if (!isQuantity(quantity) || !Number(quantity))
      throw Error("จำนวนต้องมากกว่า 0 และมีทศนิยมไม่เกิน 6 ตำแหน่ง");
    return scaled(String(quantity), PLACES);
  }
  const line = (batch_id: string, quantity: string, sign = "", note = "") => {
    const lot = lots.get(batch_id) as Lot;
    return {
      name: productName(lot.product_id),
      detail: [
        "LOT " + lot.lot,
        "หมดอายุ " + expiry(lot.expires_on),
        Number(quantity) ? inPacks(quantity, lot.product_id) : "",
        note,
      ].filter(Boolean),
      amount: sign + inBase(quantity, lot.product_id),
    };
  };
  /** One lot in one warehouse as the system knows it. */
  async function onShelf(warehouse_id: string, batch_id: string) {
    await Promise.all([lotNames([batch_id]), need("warehouses", [warehouse_id])]);
    const lot = lots.get(batch_id);
    if (!lot) throw Error("ไม่พบล็อตนี้แล้ว กรุณาเปิดรายการใหม่");
    const rows = await shelf({ warehouse_id, product_id: lot.product_id });
    await need("batches", rows.filter((candidate) => !candidate.lot).map((candidate) => candidate.batch_id));
    const row = rows.find((candidate) => candidate.batch_id === batch_id);
    const [onHand, reserved, available] = ["on_hand", "reserved", "available"].map((key) => scaled(row?.[key] ?? "0", PLACES));
    // Every delivery of a lot is kept apart, but they stand together on the shelf.
    const deliveries = rows.filter(
      (candidate) => (candidate.lot ?? lots.get(candidate.batch_id)?.lot) === lot.lot,
    );
    const text = (value: bigint) => inLot(unscaled(value, PLACES), batch_id);
    const together = deliveries.reduce((sum, delivery) => sum + scaled(delivery.on_hand, PLACES), 0n);
    const warning: Fact[] = deliveries.length > 1
      ? [["⚠ LOT นี้รับเข้า " + deliveries.length + " รอบ", "ในคลังมีรวม " + text(together) + " รายการนี้เป็นของรอบเดียวซึ่งมี " + text(onHand)]]
      : [];
    return { onHand, reserved, available, text, warning };
  }
  async function transfer(id: string) {
    const [header, parcels] = await Promise.all([
      one("transfers", id),
      load("transfers/lines", { id }) as Promise<Row[]>,
    ]);
    await Promise.all([
      need("warehouses", [header.source_id, header.destination_id]),
      lotNames(column(parcels, "batch_id")),
    ]);
    const facts: Fact[] = [
      ["จาก", name(header.source_id)],
      ["ไป", name(header.destination_id)],
      ["เลขที่ใบโอน", short(header.number)],
    ];
    return { facts, parcels };
  }
  /** What of a transfer is received or lost: one parcel, or all that is left. */
  async function arriving({ id, allocation_id, quantity }: Row, again: boolean) {
    const { facts, parcels } = await transfer(id);
    const items = parcels
      .filter((parcel) => (allocation_id ? parcel.id === allocation_id : Number(parcel.remaining) > 0))
      .map((parcel) => ({ ...parcel, taken: quantity ?? parcel.remaining }) as Row);
    if (!items.length) {
      if (!again) throw Error("ใบโอนนี้ไม่มีของค้างรับแล้ว");
      facts.push(["ของค้างรับ", "ไม่เหลือแล้ว รอบก่อนน่าจะบันทึกสำเร็จ"]);
    }
    for (const { taken, remaining, batch_id } of items)
      if (amount(trim(taken)) > scaled(remaining, PLACES) && !again)
        throw Error("ค้างรับอยู่ " + inLot(remaining, batch_id));
    return { facts: again ? [...facts, SENT_BEFORE] : facts, items };
  }
  const filled = (item: Item) => !!(item.batch_id || item.quantity);
  /** Drops transfer lines that were added but never filled in. */
  const tidy = (path: string, data: Row): Row =>
    path === "transfers" && Array.isArray(data?.additional)
      ? { ...data, additional: data.additional.filter(filled) }
      : data;

  const reviews: Record<string, (data: Row, again: boolean) => Promise<Question | undefined>> = {
    async "inventory/adjust"({ warehouse_id, batch_id, direction, quantity, reason }, again) {
      const change = amount(quantity), down = direction === "remove";
      const { onHand, reserved, text, warning } = await onShelf(warehouse_id, batch_id);
      // Not `available`: expired and recalled goods have none, and must still go.
      if (down && !again && change > onHand - reserved)
        throw Error("ลดได้ไม่เกิน " + text(onHand - reserved) + (reserved ? " เพราะจองไว้ " + text(reserved) : ""));
      const verb = down ? "ลดยอด" : "เพิ่มยอด";
      return {
        title: "ตรวจก่อน" + verb,
        facts: [
          ["คลัง", name(warehouse_id)],
          again ? SENT_BEFORE : ["ยอดคงเหลือ", text(onHand) + " → " + text(down ? onHand - change : onHand + change)],
          ["เหตุผล", reason],
          ...warning,
        ],
        lines: [line(batch_id, quantity, down ? "−" : "+")],
        confirm: verb,
      };
    },
    async "inventory/count"({ warehouse_id, batch_id, counted }, again) {
      if (!isQuantity(counted)) throw Error("จำนวนที่นับได้ต้องเป็นตัวเลข และมีทศนิยมไม่เกิน 6 ตำแหน่ง");
      const { onHand, text, warning } = await onShelf(warehouse_id, batch_id);
      const difference = scaled(counted, PLACES) - onHand;
      return {
        title: "ตรวจผลนับก่อนบันทึก",
        facts: [
          ["คลัง", name(warehouse_id)],
          ["ยอดในระบบ", text(onHand)],
          ["ส่วนต่าง", difference ? (difference < 0n ? "−" + text(-difference) : "+" + text(difference)) : "ตรงกัน"],
          ...warning,
          again ? SENT_BEFORE : ["สต็อก", "ยังไม่เปลี่ยนจนกว่าจะอนุมัติส่วนต่าง"],
        ],
        lines: [line(batch_id, counted)],
        confirm: "บันทึกผลนับ",
      };
    },
    async "inventory/approve-count"({ id, reason }, again) {
      const { warehouse_id, batch_id, expected, counted, difference } = await one("inventory/counts", id);
      const { warning } = await onShelf(warehouse_id, batch_id);
      return {
        title: "ตรวจก่อนปรับยอดตามที่นับ",
        facts: [
          ["คลัง", name(warehouse_id)],
          ["ยอดในระบบ → นับได้", inLot(expected, batch_id) + " → " + inLot(counted, batch_id)],
          ["เหตุผล", reason],
          ...warning,
          ...(again ? [SENT_BEFORE] : []),
        ],
        lines: [line(batch_id, difference.replace("-", ""), difference.startsWith("-") ? "−" : "+")],
        confirm: "ปรับยอดตามที่นับ",
      };
    },
    async "inventory/reserve"({ warehouse_id, batch_id, quantity, expires_at }, again) {
      const held = amount(quantity), { available, text } = await onShelf(warehouse_id, batch_id);
      if (!again && held > available) throw Error("จองได้ไม่เกิน " + text(available));
      // The picker of a phone starts at the present minute, which is over at once.
      if (!again && Date.parse(expires_at) <= Date.now()) throw Error("หมดเวลาจองต้องอยู่หลังจากตอนนี้");
      return {
        title: "ตรวจก่อนจอง",
        facts: [
          ["คลัง", name(warehouse_id)],
          ["จองถึง", thaiTime(expires_at)],
          again ? SENT_BEFORE : ["พร้อมขายหลังจอง", text(available - held)],
        ],
        lines: [line(batch_id, quantity)],
        confirm: "จอง",
      };
    },
    async "inventory/release"({ id }, again) {
      const held = await one("inventory/reservations", id).catch((error) => {
        if (!again) throw error; // Once released it is no longer listed.
      });
      if (!held) return;
      await Promise.all(byLot([held]));
      return {
        title: "ตรวจก่อนปล่อยจอง",
        facts: [["คลัง", name(held.warehouse_id)], ["จองถึง", thaiTime(held.expires_at)]],
        lines: [line(held.batch_id, held.quantity)],
        confirm: "ปล่อยจอง",
        cancel: "จองไว้ต่อ",
      };
    },
    async "inventory/requests"({ warehouse_id, product_id, quantity, reason }, again) {
      amount(quantity);
      const [{ warehouses }] = await Promise.all([load("workspace"), ...byProduct([{ warehouse_id, product_id }])]);
      // The API answers "not found" to this, as if the product did not exist.
      if (!warehouses.some((own: Row) => own.id === warehouse_id))
        throw Error("ขอเบิกได้เฉพาะเข้าคลังของสาขาที่เลือกอยู่");
      return {
        title: "ตรวจใบขอเบิกก่อนส่ง",
        facts: [["ขอเข้าคลัง", name(warehouse_id)], ["เหตุผล", reason], ...(again ? [SENT_BEFORE] : [])],
        lines: [{ name: productName(product_id), detail: [inPacks(quantity, product_id)], amount: inBase(quantity, product_id) }],
        confirm: "ส่งใบขอเบิก",
      };
    },
    async "inventory/request-transfer"({ id }, again) {
      const { warehouse_id, product_id, quantity, reason, employee_id } = await one("inventory/requests", id);
      await Promise.all([...byProduct([{ warehouse_id, product_id }]), ...people([{ employee_id }], "employee_id")]);
      if (!depot.id) await load("warehouses");
      const stock = depot.id ? await shelf({ warehouse_id: depot.id, product_id }) : [];
      const ready = unscaled(stock.reduce((sum, row) => sum + scaled(row.available, PLACES), 0n), PLACES);
      if (!again && depot.id && Number(ready) < Number(quantity))
        throw Error("คลังกลางมีพร้อมโอน " + inBase(ready, product_id) + " น้อยกว่าที่ขอ " + inBase(quantity, product_id));
      return {
        title: "ตรวจก่อนสร้างใบโอน",
        facts: [
          ["จาก", depot.id ? name(depot.id) : "คลังกลาง"],
          ["ไป", name(warehouse_id)],
          ["ผู้ขอ", person(employee_id) ?? "—"],
          ["เหตุผลที่ขอ", reason],
          again ? SENT_BEFORE : ["LOT", "ระบบเลือกที่หมดอายุก่อน ดูได้ตอนอนุมัติโอน"],
        ],
        lines: [{ name: productName(product_id), detail: [inPacks(quantity, product_id)], amount: inBase(quantity, product_id) }],
        confirm: "สร้างใบโอน",
      };
    },
    async transfers(data, again) {
      const { source_id, destination_id, batch_id, quantity, additional = [] } = tidy("transfers", data);
      if (source_id === destination_id) throw Error("ต้นทางและปลายทางต้องเป็นคนละคลัง");
      const items: Item[] = [{ batch_id, quantity }, ...additional];
      items.forEach((item, index) => {
        const at = "รายการที่ " + (index + 1) + ": ", twin = items.findIndex((other) => other.batch_id === item.batch_id);
        if (!item.batch_id) throw Error(at + "ยังไม่ได้เลือกล็อต");
        if (twin < index) throw Error(at + "เลือกล็อตเดียวกับรายการที่ " + (twin + 1));
        if (!isQuantity(item.quantity) || !Number(item.quantity)) throw Error(at + "จำนวนต้องมากกว่า 0 และมีทศนิยมไม่เกิน 6 ตำแหน่ง");
      });
      const [stock] = await Promise.all([
        shelf({ warehouse_id: source_id }),
        lotNames(items.map((item) => item.batch_id!)),
        need("warehouses", [source_id, destination_id]),
      ]);
      return {
        title: "ตรวจใบโอนก่อนสร้าง",
        facts: [
          ["จาก", name(source_id)],
          ["ไป", name(destination_id)],
          again ? SENT_BEFORE : ["สต็อก", "ยังไม่ตัดจนกว่าจะอนุมัติโอน"],
        ],
        // The form offers every lot there is, not only those of the source.
        lines: items.map((item) => {
          const ready = stock.find((row) => row.batch_id === item.batch_id)?.available ?? "0";
          return line(item.batch_id!, item.quantity!, "", Number(ready) < Number(item.quantity)
            ? "⚠ ต้นทางมีพร้อมโอน " + inLot(ready, item.batch_id!) + " อนุมัติไม่ได้จนกว่าจะมีของพอ"
            : "");
        }),
        confirm: "สร้างใบโอน",
      };
    },
    async "transfers/approve"({ id }, again) {
      const { facts, parcels } = await transfer(id);
      return {
        title: "ตรวจก่อนอนุมัติโอน",
        facts: [...facts, again ? SENT_BEFORE : ["เมื่ออนุมัติ", "ตัดสต็อกต้นทางทันที"]],
        lines: parcels.map((parcel) => line(parcel.batch_id, parcel.quantity)),
        confirm: "อนุมัติโอน",
        cancel: "ยังไม่อนุมัติ",
      };
    },
    async "transfers/receive"(data, again) {
      const { facts, items } = await arriving(data, again);
      return {
        title: "ตรวจก่อนรับโอนเข้าคลัง",
        facts,
        lines: items.map((item) => line(item.batch_id, item.taken)),
        confirm: "รับเข้าคลัง",
      };
    },
    async "transfers/loss"(data, again) {
      const { facts, items } = await arriving(data, again);
      return {
        title: "ตรวจก่อนบันทึกของสูญหาย",
        facts: [...facts, ["เหตุผล", data.reason], ["ผลที่เกิดขึ้น", "ตัดออกจากของระหว่างโอน รับเข้าภายหลังไม่ได้"]],
        lines: items.map((item) => line(item.batch_id, item.taken, "−")),
        confirm: "บันทึกสูญหาย",
        danger: true,
      };
    },
    async "transfers/cancel"({ id, reason }, again) {
      const { facts, parcels } = await transfer(id);
      return {
        title: "ตรวจก่อนยกเลิกใบโอน",
        facts: [...facts, ["เหตุผล", reason], ...(again ? [SENT_BEFORE] : [])],
        lines: parcels.map((parcel) => line(parcel.batch_id, parcel.quantity)),
        confirm: "ยกเลิกใบโอน",
        cancel: "ไม่ยกเลิก",
        danger: true,
      };
    },
    async "inventory/recall"({ batch_id, reference, reason }, again) {
      await lotNames([batch_id]);
      if (!lots.has(batch_id)) throw Error("ไม่พบล็อตนี้แล้ว กรุณาเปิดรายการใหม่");
      const { name, detail } = line(batch_id, "0");
      return {
        title: "ตรวจก่อนเรียกคืนยา",
        facts: [
          ["เลขอ้างอิง", reference],
          ["เหตุผล", reason],
          ["ผลที่เกิดขึ้น", "ทุกคลังขาย จอง และโอน LOT นี้ไม่ได้อีก รวมทุกรอบที่รับเข้า และยกเลิกการเรียกคืนไม่ได้"],
          ...(again ? [SENT_BEFORE] : []),
        ],
        lines: [{ name, detail, amount: "ทั้ง LOT" }],
        confirm: "เรียกคืน LOT นี้",
        danger: true,
      };
    },
    async "inventory/dispose"({ id, reason }, again) {
      const held = await one("inventory/quarantine", id);
      await need("warehouses", [held.warehouse_id]);
      return {
        title: "ตรวจก่อนบันทึกการกำจัด",
        facts: [["คลัง", name(held.warehouse_id)], ["เหตุผล", reason], ...(again ? [SENT_BEFORE] : [])],
        lines: [{ name: held.name, detail: ["LOT " + held.lot], amount: plain(held.quantity) + " หน่วยฐาน" }],
        confirm: "บันทึกการกำจัด",
        danger: true,
      };
    },
  };
  const review = async (path: string, data: Row, again: boolean) => reviews[path]?.(data, again);

  /** A lot in the searchable list. The page knows only some of the products. */
  const lotLabel = (id: string) => {
    const lot = lots.get(id);
    return lot && goods(id) + " · หมดอายุ " + expiry(lot.expires_on);
  };
  return { lists, balances, shelf, review, tidy, lotLabel };
}
