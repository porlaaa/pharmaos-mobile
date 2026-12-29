import type { Question } from "./Confirm";
import type { Choice } from "./Picker";
import {
  baht, column, createNames, isId, isQuantity, lineTotal, plain, scaled, short, trim,
  type Access, type List, type Row,
} from "./names";
import { createReceiving } from "./receiving";
import { createStock } from "./stock";

// Sits between the shared pages and the API: puts names in the lists and describes
// what is about to be sent for review. Ids that later requests need (row id,
// status, request bodies) are never changed. Orders are described here, goods that
// arrive in receiving.ts and goods in the warehouse in stock.ts.

const NAME_WAIT_MS = 4000; // Names are a help. They must not hold up a list.
const PRODUCTS_LOADED = 100; // The pages load no more products than this.

const isMoney = (value: unknown) => /^\d{1,12}(\.\d{1,2})?$/.test(String(value));

export function createPurchasing(access: Access) {
  const book = createNames(access), { need, one, name, person, pack, unitLabel, units } = book;
  const { get, can } = access;
  const receiving = createReceiving(book, access), stock = createStock(book, access);

  const lists: Record<string, List> = {
    ...receiving.lists,
    ...stock.lists,
    purchases: {
      names: (rows) => [need("suppliers", column(rows, "supplier_id")), need("warehouses", column(rows, "warehouse_id"))],
      // Key order is reading order on the card. `name` is also the line that the
      // page shows in its forms. The order number gets its own heading: under
      // `number` the page would offer it as the number of the supplier's invoice.
      show: ({ supplier_id, total, status, number, ...row }) => ({
        name: name(supplier_id),
        total,
        status,
        ...row,
        warehouse_id: name(row.warehouse_id),
        "เลขที่ใบสั่งซื้อ": short(number),
      }),
    },
    "purchases/requests": {
      names: (rows) => [
        need("workspace/units", column(rows, "unit_id")),
        need("warehouses", column(rows, "warehouse_id")),
        // Only an administrator may read other people's names.
        ...(can("admin")
          ? [need("admin/employees", [...column(rows, "employee_id"), ...column(rows, "approved_by")])]
          : []),
      ],
      // `name` is also the line that the page shows in its approve and reject
      // forms. The request's own reason gets its own heading: under `reason` the
      // page would offer it as the reason for rejecting.
      show: ({ unit_id, quantity, warehouse_id, reason, employee_id, ...row }) => {
        const unit = units.get(unit_id);
        return {
          name: unit?.name ?? short(unit_id),
          quantity: plain(quantity) + (unit ? " × " + pack(unit) : ""),
          warehouse_id: name(warehouse_id),
          "เหตุผลที่ขอ": reason,
          employee_id: person(employee_id),
          ...row,
          approved_by: person(row.approved_by),
          document_id: row.document_id && short(row.document_id),
        };
      },
    },
    "supplier-products": {
      names: (rows) => [need("suppliers", column(rows, "supplier_id")), need("workspace/units", column(rows, "unit_id"))],
      show: ({ supplier_id, unit_id, ...row }) => ({
        supplier_id: name(supplier_id),
        unit_id: unitLabel(unit_id) ?? short(unit_id),
        ...row,
      }),
    },
  };

  async function read(path: string, data?: Row) {
    const rows = await (path === "inventory/balances" ? stock.balances(data!) : book.load(path, data));
    // The page offers the size of a scanned pack as the quantity to receive.
    if (path === "products/scan" && rows.product)
      return { ...rows, product: { ...rows.product, factor: trim(rows.product.factor) } };
    const view = data?.offset !== undefined ? "#tab" : isId(data?.q) ? "#scan" : "";
    const list = lists[path + view] ?? lists[path];
    if (!list || !Array.isArray(rows) || !rows.length) return rows;
    if (list.names)
      await Promise.race([
        Promise.allSettled(list.names(rows)),
        new Promise((resolve) => setTimeout(resolve, NAME_WAIT_MS)),
      ]);
    return rows.map(list.show);
  }

  type Line = { unit_id: string; quantity: string; unit_price: string; name?: string; factor?: string };
  function describe(line: Line) {
    // Units of archived products are no longer listed. Use what the line knows.
    const { name, ...packing } = units.get(line.unit_id) ??
      { name: line.name ?? short(line.unit_id), unit: "หน่วย", factor: line.factor ?? "1" };
    return {
      name,
      detail: plain(line.quantity) + " × " + pack({ name, ...packing }) + "\nหน่วยละ " + baht(scaled(line.unit_price, 2)),
      amount: baht(lineTotal(line.quantity, line.unit_price)),
    };
  }
  function checkLine({ unit_id, quantity, unit_price }: Line, index = 0) {
    const line = "รายการที่ " + (index + 1) + ": ";
    if (!unit_id) throw Error(line + "ยังไม่ได้เลือกสินค้า");
    if (!isQuantity(quantity) || !Number(quantity))
      throw Error(line + "จำนวนต้องมากกว่า 0 และมีทศนิยมไม่เกิน 6 ตำแหน่ง");
    if (!isMoney(unit_price)) throw Error(line + "ราคาต่อหน่วยมีทศนิยมได้ไม่เกิน 2 ตำแหน่ง");
  }
  const filled = (item?: Partial<Line>) => !!(item?.unit_id || item?.quantity || item?.unit_price);
  /** Drops order lines that were added but never filled in. */
  const tidy = (path: string, data: Row): Row =>
    path === "purchases" && Array.isArray(data?.items)
      ? { ...data, items: data.items.filter(filled) }
      : stock.tidy(path, data);
  // What the user is about to commit to. Undefined means nothing to review.
  // `again` is true when this very request was sent before and got no answer.
  async function review(path: string, data: Row, again = false): Promise<Question | undefined> {
    if (path === "purchases") {
      // The server checks this again. It does not say which line is wrong, and
      // on a phone the lines are spread over several screens.
      data.items?.forEach((item: Line, index: number) => filled(item) && checkLine(item, index));
      const items: Line[] = tidy(path, data).items ?? [];
      if (!data.document_number !== !data.document_date) return; // The server explains this one.
      await Promise.all([
        need("workspace/units", items.map((i) => i.unit_id)),
        need("suppliers", [data.supplier_id]),
        need("warehouses", [data.warehouse_id]),
      ]);
      return {
        title: "ตรวจใบสั่งซื้อก่อนบันทึก",
        facts: [
          ["ผู้จำหน่าย", name(data.supplier_id)],
          ["เข้าคลัง", name(data.warehouse_id)],
          ...(data.document_number
            ? [["ใบส่งสินค้า", data.document_number + " · " + data.document_date] as [string, string]]
            : []),
        ],
        lines: items.map(describe),
        total: baht(items.reduce((sum, i) => sum + lineTotal(i.quantity, i.unit_price), 0n)),
        confirm: "บันทึกใบสั่งซื้อ",
      };
    }
    if (path === "purchases/request-order") {
      const request = await one("purchases/requests", data.id);
      checkLine({ ...request, unit_price: data.unit_price } as Row as Line);
      await Promise.all([
        need("workspace/units", [request.unit_id]),
        need("suppliers", [data.supplier_id]),
        need("warehouses", [request.warehouse_id]),
        // Good to know, but not a reason to hold up the order.
        can("admin") && need("admin/employees", [request.employee_id]).catch(() => {}),
      ]);
      const line = { ...request, unit_price: data.unit_price } as Row as Line;
      return {
        title: "ตรวจก่อนสร้างใบสั่งซื้อ",
        facts: [
          ["ผู้จำหน่าย", name(data.supplier_id)],
          ["เข้าคลัง", name(request.warehouse_id)],
          ["ผู้ขอ", person(request.employee_id) ?? "—"],
          ["เหตุผลที่ขอ", request.reason],
        ],
        lines: [describe(line)],
        total: baht(lineTotal(line.quantity, line.unit_price)),
        confirm: "สร้างใบสั่งซื้อ",
      };
    }
    if (path === "purchases/approve") {
      const [order, lines] = await Promise.all([
        one("purchases", data.id),
        get("purchases/lines", { purchase_id: data.id }) as Promise<Line[]>,
      ]);
      await Promise.all([
        need("workspace/units", lines.map((l) => l.unit_id)),
        need("suppliers", [order.supplier_id]),
        need("warehouses", [order.warehouse_id]),
      ]);
      return {
        title: "ตรวจก่อนอนุมัติใบสั่งซื้อ",
        facts: [
          ["ผู้จำหน่าย", name(order.supplier_id)],
          ["เข้าคลัง", name(order.warehouse_id)],
          ["เลขที่ใบสั่งซื้อ", short(order.number)],
        ],
        lines: lines.map(describe),
        total: baht(scaled(order.total, 2)),
        confirm: "อนุมัติใบสั่งซื้อ",
        cancel: "ยังไม่อนุมัติ",
      };
    }
    return (await receiving.review(path, data, again)) ?? stock.review(path, data, again);
  }

  /** What the searchable list offers, with full names for packs and lots. */
  async function choices(offered: Choice[], findable: boolean): Promise<Choice[]> {
    const named = offered.map(([id, text]): Choice => [id, unitLabel(id) ?? stock.lotLabel(id) ?? text]);
    if (!findable || offered.length < PRODUCTS_LOADED) return named;
    // A search among the first products would say that the others do not exist.
    // The units name them all, and the page can find the one that is chosen.
    await book.once("workspace/units", () => book.load("workspace/units")).catch(() => {});
    const { products } = book, known = new Set(offered.map(([id]) => id));
    if (!offered.some(([id]) => products.has(id))) return named;
    const others = Array.from(products, ([id, { name }]): Choice => [id, name]).filter(([id]) => !known.has(id));
    return [...named, ...others];
  }
  return { read, review, tidy, choices };
}
