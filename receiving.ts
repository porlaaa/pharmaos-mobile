import type { Question } from "./Confirm";
import {
  column, isQuantity, plain, scaled, SENT_BEFORE, short, thaiDate, trim, unscaled,
  type Access, type List, type Names, type Row,
} from "./names";

// Receiving goods and sending them back: names for the history, and a review of
// every delivery. Confirming moves stock and cannot be undone, while the forms
// hide the product or spread the lines over many screens.

type Item = { line_id: string; unit_id?: string; quantity: string; lot: string; expires_on: string };

const FAR_YEARS = 10; // Further away, the year was probably typed as พ.ศ.
const PLACES = 12; // Packs and factors have 6 decimals each.
const ORDER_NUMBER = /^[0-9a-f-]{8,36}$/; // Whole, or as much of it as a card shows.

/** `shelf` reads the stock of one warehouse, see stock.ts. */
export function createReceiving(book: Names, { can }: Access, shelf: (data: Row) => Promise<Row[]>) {
  const { load, once, mentioning, need, needProducts, one, name, productName, person, pack, inBase, units, orders, lots, lines } = book;

  async function orderNames(rows: Row[]) {
    await need("purchases", column(rows, "purchase_id"));
    const found = column(rows, "purchase_id").map((id) => orders.get(id) ?? {});
    await Promise.all([need("suppliers", column(found, "supplier_id")), need("warehouses", column(found, "warehouse_id"))]);
  }
  const lotOf = ({ id, batch_id }: Row) => lots.get(batch_id) ?? lots.get(id);
  // LOT numbers need the inventory scope. Without it the receiving documents still
  // name them, except for goods that were received one by one. Those never get one,
  // and asking for it at every view would use up the requests of the whole shop.
  const undocumented = new Set<string>();
  const lotNames = (rows: Row[]): Promise<unknown> =>
    can("inventory")
      ? need("batches", column(rows, "batch_id"))
      : Promise.all(
          column(rows.filter((row) => !lotOf(row) && !undocumented.has(row.receipt_id)), "receipt_id").map((id) =>
            once("purchases/receipt-document" + id, async () => {
              const { items } = await load("purchases/receipt-document", { id });
              for (const item of items) lots.set(item.id, item);
            }).catch(({ status }) => status === 404 && undocumented.add(id)),
          ),
        );
  /** What a row of the receiving history stands for. */
  function received(row: Row) {
    const lot = lotOf(row), order = orders.get(row.purchase_id);
    return {
      product: productName(row.product_id),
      lot: lot
        ? "LOT " + lot.lot
        : can("inventory") ? "ยังโหลด LOT ไม่ได้ (" + short(row.batch_id) + ")" : "ไม่มีสิทธิ์ดู LOT",
      expiry: lot?.expires_on ? thaiDate(lot.expires_on) : "—",
      supplier: order ? name(order.supplier_id) : "—",
      order: order ? short(order.number) : "—",
    };
  }

  // A card shows the number of its order. The API searches the rows, which hold the id.
  async function search(words: string): Promise<string> {
    const typed = words.trim().toLowerCase();
    if (!ORDER_NUMBER.test(typed)) return words;
    const found = () => Array.from(orders.values()).find(({ number }) => number.startsWith(typed))?.id;
    if (!found()) await once("purchases" + typed, () => mentioning("purchases", typed)).catch(() => {});
    return found() ?? words;
  }

  const lists: Record<string, List> = {
    "purchases/receipts": {
      search,
      names: (rows) => [
        needProducts(column(rows, "product_id")),
        need("warehouses", column(rows, "warehouse_id")),
        orderNames(rows),
        lotNames(rows),
      ],
      // The return form shows `name`. Under `quantity` it would also offer to send
      // back everything, one tap away from leaving the stock.
      show: ({ id, created_at, org_id, cost, quantity, warehouse_id, ...ids }) => {
        const { product, lot, expiry, supplier, order } = received({ id, ...ids });
        return {
          id,
          org_id,
          name: product + " · " + lot,
          "หมดอายุ": expiry,
          "จำนวนที่รับ": inBase(quantity, ids.product_id),
          cost,
          supplier_id: supplier,
          warehouse_id: name(warehouse_id),
          created_at,
          "เลขที่ใบสั่งซื้อ": order,
        };
      },
    },
    "purchases/receipt-documents": {
      search,
      names: (rows) => [
        orderNames(rows),
        // Only an administrator may read other people's names.
        ...(can("admin") ? [need("admin/employees", column(rows, "actor_id"))] : []),
      ],
      show: ({ id, created_at, number, purchase_id, document_number, document_date, actor_id }) => {
        const order = orders.get(purchase_id);
        return {
          id,
          name: order ? name(order.supplier_id) : "—",
          document_number,
          document_date,
          created_at,
          warehouse_id: order ? name(order.warehouse_id) : "—",
          "ผู้ตรวจรับ": person(actor_id),
          "เลขที่ใบสั่งซื้อ": order ? short(order.number) : "—",
          "เลขที่ใบรับ": short(number),
        };
      },
    },
    // The pages calculate with these numbers. Only the endless zeros have to go.
    "purchases/lines": {
      names: (rows) => [need("workspace/units", column(rows, "unit_id"))],
      show: (row) => {
        const unit = units.get(row.unit_id);
        const ordered = unit ? " · สั่ง " + plain(row.quantity) + " × " + pack(unit) : "";
        return { ...row, name: row.name + ordered, remaining: trim(row.remaining) };
      },
    },
    "workspace/units": { show: (row) => ({ ...row, factor: trim(row.factor) }) },
  };

  /** Base units in one item. Goods received one by one are counted in them already. */
  function base({ unit_id, quantity }: Item) {
    if (!isQuantity(quantity) || !Number(quantity))
      throw Error("จำนวนต้องมากกว่า 0 และมีทศนิยมไม่เกิน 6 ตำแหน่ง");
    return unit_id
      ? scaled(quantity, 6) * scaled(units.get(unit_id)?.factor ?? "1", 6)
      : scaled(quantity, PLACES);
  }
  // The server refuses these too, but does not say which line is wrong.
  // `again`: an earlier try may have been stored, and then nothing is left.
  function check(items: Item[], ordered: Row[], again: boolean) {
    const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    const taken = new Map<string, bigint>();
    const expiries = new Map<string, { expires_on: string; at: number }>();
    items.forEach((item, index) => {
      try {
        const { line_id, lot, expires_on } = item;
        const total = (taken.get(line_id) ?? 0n) + base(item);
        taken.set(line_id, total);
        const line = ordered.find((row) => row.id === line_id);
        if (!line) throw Error("ไม่พบสินค้านี้ในใบสั่งซื้อแล้ว กรุณาเปิดรายการใหม่");
        if (expires_on <= today) throw Error("หมดอายุแล้วเมื่อ " + thaiDate(expires_on));
        if (!again && total > scaled(line.remaining, PLACES))
          throw Error("เกินยอดค้างรับ " + inBase(line.remaining, line.product_id));
        const same = expiries.get(line.product_id + lot);
        if (same && same.expires_on !== expires_on)
          throw Error("LOT " + lot + " หมดอายุไม่ตรงกับรายการที่ " + (same.at + 1));
        expiries.set(line.product_id + lot, { expires_on, at: index });
      } catch (error) {
        throw items.length > 1 ? Error("รายการที่ " + (index + 1) + ": " + (error as Error).message) : error;
      }
    });
    return taken;
  }
  const label = (lot: string, expires_on: string) => [
    "LOT " + lot,
    "หมดอายุ " + thaiDate(expires_on),
    ...(Number(expires_on.slice(0, 4)) > new Date().getFullYear() + FAR_YEARS
      ? ["⚠ ปีหมดอายุไกลผิดปกติ ตรวจว่ากรอกเป็นปี ค.ศ."]
      : []),
  ];

  async function review(path: string, data: Row, again: boolean): Promise<Question | undefined> {
    if (path === "purchases/receive-batch" || path === "purchases/receive") {
      const batch = path === "purchases/receive-batch";
      const items: Item[] = batch ? data.items : [data as Item];
      const purchase_id = batch ? data.purchase_id : lines.get(data.line_id)?.purchase_id;
      if (!purchase_id) throw Error("ไม่พบใบสั่งซื้อของรายการนี้ กรุณาเปิดรายการใหม่");
      const [order, ordered] = await Promise.all([
        one("purchases", purchase_id),
        load("purchases/lines", { purchase_id }) as Promise<Row[]>,
      ]);
      await Promise.all([
        need("workspace/units", [...ordered.map((line) => line.unit_id), ...items.map((item) => item.unit_id)]),
        needProducts(column(ordered, "product_id")),
        need("suppliers", [order.supplier_id]),
        need("warehouses", [order.warehouse_id]),
      ]);
      const taken = check(items, ordered, again);
      const open = ordered.filter((line) => scaled(line.remaining, PLACES) > (taken.get(line.id) ?? 0n)).length;
      return {
        title: "ตรวจก่อนรับเข้าสต็อก",
        facts: [
          ["ผู้จำหน่าย", name(order.supplier_id)],
          ["รับเข้าคลัง", name(order.warehouse_id)],
          ...(batch
            ? [["ใบส่งสินค้า", data.document_number + " · " + thaiDate(data.document_date)] as [string, string]]
            : []),
          again
            ? SENT_BEFORE
            : ["หลังรับรอบนี้", open ? "ยังค้างรับ " + open + " จาก " + ordered.length + " รายการ" : "รับครบตามใบสั่งซื้อ"],
        ],
        lines: items.map((item) => {
          const line = ordered.find((row) => row.id === item.line_id)!;
          const unit = units.get(item.unit_id ?? line.unit_id);
          // One by one the form asks for base units, and a number of boxes typed
          // there by mistake looks right until it is shown as packs.
          const packs = item.unit_id ? item.quantity : (Number(item.quantity) / Number(line.factor)).toFixed(4);
          return {
            name: line.name,
            detail: [
              ...(unit ? [(item.unit_id ? "" : "เท่ากับ ") + plain(packs) + " × " + pack(unit)] : []),
              ...label(item.lot, item.expires_on),
            ],
            amount: inBase(unscaled(base(item), PLACES), line.product_id),
          };
        }),
        confirm: "รับเข้าสต็อก",
      };
    }
    if (path === "purchases/return") {
      const row = await one("purchases/receipts", data.received_id);
      const { warehouse_id, product_id, batch_id } = row;
      const [stock] = await Promise.all([
        again ? [] : shelf({ warehouse_id, product_id }), // The first try may have taken it out.
        needProducts([product_id]),
        need("warehouses", [warehouse_id]),
        orderNames([row]),
        lotNames([row]),
      ]);
      const wanted = base(data as Item);
      if (wanted > scaled(row.quantity, PLACES))
        throw Error("คืนได้ไม่เกินที่รับไว้ " + inBase(row.quantity, product_id));
      // Some of it may have left since. Without a row the account cannot see this
      // stock, and the API decides.
      const balance = stock.find((candidate) => candidate.batch_id === batch_id);
      if (balance) {
        // Not `available`: recalled and expired goods have none, and still go back.
        const left = scaled(balance.on_hand, PLACES) - scaled(balance.reserved, PLACES);
        if (wanted > left)
          throw Error(
            "คืนได้ไม่เกิน " + inBase(unscaled(left, PLACES), product_id) +
              (Number(balance.reserved) ? " เพราะจองไว้ " + inBase(balance.reserved, product_id) : " ตามที่เหลือในคลัง"),
          );
      }
      const { product, lot, expiry, supplier } = received(row);
      return {
        title: "ตรวจก่อนคืนผู้จำหน่าย",
        facts: [
          ["คืนให้", supplier],
          ["ออกจากคลัง", name(row.warehouse_id)],
          ["รับเข้าไว้", inBase(row.quantity, row.product_id)],
          ...(data.invoice_number ? [["ใบแจ้งหนี้", data.invoice_number] as [string, string]] : []),
          ...(again ? [SENT_BEFORE] : []),
        ],
        lines: [{ name: product, detail: [lot, "หมดอายุ " + expiry], amount: inBase(data.quantity, row.product_id) }],
        confirm: "คืนผู้จำหน่าย",
      };
    }
  }

  return { lists, review };
}
