import type { Question } from "./Confirm";

// Purchasing lists and writes carry ids only. On a phone the shared table shows
// them as two-line UUIDs, so an approver cannot tell what is being approved.
// This layer sits between the shared pages and the API: it puts names in the
// lists and describes each order for review before it is sent. Ids that later
// requests need (row id, status, request bodies) are never changed.
// The names part can go once the API returns names itself.

export type Row = Record<string, any>;
type Unit = { name: string; unit: string; factor: string };
type Access = {
  get: (path: string, data?: Row) => Promise<any>;
  can: (scope: string) => boolean;
  employee: string;
  branches: { branch_id: string; name: string }[];
};

const NAME_WAIT_MS = 4000; // Names are a help. They must not hold up a list.
const LARGEST_PAGE = 500;

const isId = (value: unknown) =>
  typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
// The list search matches these first characters too.
const short = (value: string) => (isId(value) ? value.slice(0, 8) : value);

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+$)/g, ",");
/** 12.500000 → 12.5, 1000.000000 → 1,000 */
export function plain(value: string) {
  const [whole, part = ""] = String(value).split(".");
  const kept = part.replace(/0+$/, "");
  return group(whole) + (kept && "." + kept);
}
const scaled = (value: string, places: number) => {
  const [whole, part = ""] = value.split(".");
  return BigInt(whole + part.padEnd(places, "0"));
};
/** Satang for one line. The server rounds each line half up before adding. */
export const lineTotal = (quantity: string, price: string) =>
  (scaled(quantity, 6) * scaled(price, 2) + 500000n) / 1000000n;
export function baht(satang: bigint) {
  const digits = satang.toString().padStart(3, "0");
  return "฿" + group(digits.slice(0, -2)) + "." + digits.slice(-2);
}
const isQuantity = (value: unknown) => /^\d{1,10}(\.\d{1,6})?$/.test(String(value));
const isMoney = (value: unknown) => /^\d{1,12}(\.\d{1,2})?$/.test(String(value));

export function createPurchasing({ get, can, employee, branches }: Access) {
  const names = new Map<string, string>();
  const units = new Map<string, Unit>();
  const loads = new Map<string, Promise<unknown>>();

  // Every answer that passes teaches names, so most lookups need no request.
  const teach: Record<string, (row: Row) => unknown> = {
    suppliers: (row) => names.set(row.id, row.code + " · " + row.name),
    "admin/employees": (row) => names.set(row.id, row.name),
    "workspace/units": ({ id, name, unit, factor }) => units.set(id, { name, unit, factor }),
    warehouses: (row) => {
      const place = row.central
        ? "คลังกลาง"
        : branches.find((b) => b.branch_id === row.branch_id)?.name;
      names.set(row.id, row.code + (place ? " · " + place : ""));
    },
  };
  async function load(path: string, data?: Row): Promise<any> {
    // The list of warehouses needs the inventory scope. A buyer without it still
    // reads the branch's own warehouses with the workspace, and may order for them.
    if (path === "warehouses" && !can("inventory")) return (await load("workspace")).warehouses;
    const answer = await get(path, data);
    if (path === "workspace") {
      if (answer.employee) names.set(employee, answer.employee.name);
      answer.warehouses?.forEach(teach.warehouses);
    } else if (teach[path] && Array.isArray(answer)) answer.forEach(teach[path]);
    return answer;
  }
  // A failed load is forgotten, so that the next view tries again.
  function once(key: string, task: () => Promise<unknown>) {
    const running = loads.get(key) ?? task().catch((error) => {
      loads.delete(key);
      throw error;
    });
    loads.set(key, running);
    return running;
  }
  /** Loads the names that are still unknown: the list, then what it left out. */
  async function need(path: string, ids: (string | undefined)[]) {
    const missing = () => ids.filter((id): id is string => !!id && !names.has(id) && !units.has(id));
    const whole = path === "workspace/units"; // The only list without pages.
    if (missing().length) await once(path, () => load(path, whole ? undefined : { limit: LARGEST_PAGE }));
    const left = missing();
    if (whole && left.length) await once(path + left, () => load(path));
    else await Promise.all(left.map((id) => once(path + id, () => load(path, { q: id, limit: 1 }))));
  }

  const name = (id: string) => names.get(id) ?? short(id);
  const person = (id: string | null) =>
    id && (names.get(id) ?? "ดูชื่อไม่ได้ · " + short(id));
  const pack = ({ unit, factor }: Unit) =>
    unit + (Number(factor) === 1 ? "" : " (" + plain(factor) + " หน่วยฐาน)");
  /** Full product and pack name for a unit, or undefined for any other id. */
  const unitLabel = (id: string) => {
    const unit = units.get(id);
    return unit && unit.name + " · " + pack(unit);
  };
  const column = (rows: Row[], key: string): string[] => [...new Set(rows.map((row) => row[key]))];

  const lists: Record<string, { names: (rows: Row[]) => Promise<unknown>[]; show: (row: Row) => Row }> = {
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
    const rows = await load(path, data);
    const list = lists[path];
    if (!list || !Array.isArray(rows) || !rows.length) return rows;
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
    path === "purchases" && Array.isArray(data?.items) ? { ...data, items: data.items.filter(filled) } : data;
  async function one(path: string, id: string) {
    const [row] = await get(path, { q: id, limit: 1 });
    if (row?.id !== id) throw Error("ไม่พบเอกสารนี้แล้ว กรุณาเปิดรายการใหม่");
    return row as Row;
  }

  // What the user is about to commit to. Undefined means nothing to review.
  async function review(path: string, data: Row): Promise<Question | undefined> {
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
  }

  return { read, review, tidy, unitLabel };
}
