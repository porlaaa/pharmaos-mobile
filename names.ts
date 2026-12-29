// Lists and writes carry ids only. On a phone the shared table shows them as
// two-line UUIDs, so nobody can tell what is being approved or received. This is
// the book of names behind purchasing.ts and receiving.ts, with the number and
// date formats they share. It can go once the API returns names itself.

export type Row = Record<string, any>;
export type Unit = { name: string; unit: string; factor: string };
export type Access = {
  get: (path: string, data?: Row) => Promise<any>;
  can: (scope: string) => boolean;
  employee: string;
  user: string;
  branches: { branch_id: string; name: string }[];
};

/** How a list is shown: the names it needs, then each row with them. */
export type List = {
  names?: (rows: Row[]) => Promise<unknown>[];
  show: (row: Row) => Row;
};

const LARGEST_PAGE = 500;
// These lists grow without end, and the newest rows are the ones asked about.
const RECENT: Record<string, number> = { batches: 100, purchases: 100 };

const isId = (value: unknown) =>
  typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
// The list search matches these first characters too.
export const short = (value: string) => (isId(value) ? value.slice(0, 8) : value);

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+$)/g, ",");
/** 12.500000 → 12.5, 1000.000000 → 1000. For values that the page calculates with. */
export function trim(value: string) {
  const [whole, part = ""] = String(value).split(".");
  const kept = part.replace(/0+$/, "");
  return whole + (kept && "." + kept);
}
/** 12.500000 → 12.5, 1000.000000 → 1,000 */
export function plain(value: string) {
  const [whole, part] = trim(value).split(".");
  return group(whole) + (part ? "." + part : "");
}
export const scaled = (value: string, places: number) => {
  const [whole, part = ""] = value.split(".");
  return BigInt(whole + part.padEnd(places, "0"));
};
/** The reverse of scaled. */
export function unscaled(value: bigint, places: number) {
  const digits = value.toString().padStart(places + 1, "0");
  return digits.slice(0, -places) + "." + digits.slice(-places);
}
/** Satang for one line. The server rounds each line half up before adding. */
export const lineTotal = (quantity: string, price: string) =>
  (scaled(quantity, 6) * scaled(price, 2) + 500000n) / 1000000n;
export function baht(satang: bigint) {
  const digits = satang.toString().padStart(3, "0");
  return "฿" + group(digits.slice(0, -2)) + "." + digits.slice(-2);
}
export const isQuantity = (value: unknown) => /^\d{1,10}(\.\d{1,6})?$/.test(String(value));

const MONTHS = "ม.ค. ก.พ. มี.ค. เม.ย. พ.ค. มิ.ย. ก.ค. ส.ค. ก.ย. ต.ค. พ.ย. ธ.ค.".split(" ");
/** 2028-11-30 → 30 พ.ย. 2571 (ค.ศ. 2028). Boxes print either year, so show both. */
export function thaiDate(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  return day + " " + MONTHS[month - 1] + " " + (year + 543) + " (ค.ศ. " + year + ")";
}

export const column = (rows: Row[], key: string): string[] => [...new Set(rows.map((row) => row[key]))];

export type Names = ReturnType<typeof createNames>;
export function createNames({ get, can, employee, user, branches }: Access) {
  const names = new Map<string, string>();
  const units = new Map<string, Unit>();
  const products = new Map<string, { name: string; base?: string }>();
  const orders = new Map<string, Row>();
  const lots = new Map<string, { lot: string; expires_on: string }>();
  const lines = new Map<string, Row>();
  const books = [names, units, products, orders, lots];
  const loads = new Map<string, Promise<unknown>>();

  // Every answer that passes teaches names, so most lookups need no request.
  const teach: Record<string, (row: Row) => unknown> = {
    suppliers: (row) => names.set(row.id, row.code + " · " + row.name),
    // Documents point to the user, requests to the employee.
    "admin/employees": (row) => names.set(row.id, row.name).set(row.user_id, row.name),
    "workspace/units": ({ id, product_id, name, unit, factor }) => {
      units.set(id, { name, unit, factor });
      const base = Number(factor) === 1 ? unit : products.get(product_id)?.base;
      products.set(product_id, { name, base });
    },
    warehouses: (row) => {
      const place = row.central
        ? "คลังกลาง"
        : branches.find((b) => b.branch_id === row.branch_id)?.name;
      names.set(row.id, row.code + (place ? " · " + place : ""));
    },
    purchases: (row) => orders.set(row.id, row),
    "purchases/lines": (row) => lines.set(row.id, row),
    batches: (row) => lots.set(row.id, row as { lot: string; expires_on: string }),
  };
  async function load(path: string, data?: Row): Promise<any> {
    // The list of warehouses needs the inventory scope. A buyer without it still
    // reads the branch's own warehouses with the workspace, and may order for them.
    if (path === "warehouses" && !can("inventory")) return (await load("workspace")).warehouses;
    const answer = await get(path, data);
    if (path === "workspace") {
      if (answer.employee) names.set(employee, answer.employee.name).set(user, answer.employee.name);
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
    const missing = () => ids.filter((id): id is string => !!id && !books.some((book) => book.has(id)));
    const whole = path === "workspace/units"; // The only list without pages.
    if (missing().length)
      await once(path, () => load(path, whole ? undefined : { limit: RECENT[path] ?? LARGEST_PAGE }));
    const left = missing();
    if (whole && left.length) await once(path + left, () => load(path));
    else await Promise.all(left.map((id) => once(path + id, () => load(path, { q: id, limit: 1 }))));
  }
  async function one(path: string, id: string) {
    const [row] = await get(path, { q: id, limit: 1 });
    if (row?.id !== id) throw Error("ไม่พบเอกสารนี้แล้ว กรุณาเปิดรายการใหม่");
    return row as Row;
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
  /** 300 เม็ด. The stock is counted in base units, whatever the pack was. */
  const inBase = (quantity: string, product_id: string) =>
    plain(quantity) + " " + (products.get(product_id)?.base ?? "หน่วยฐาน");

  return { load, once, need, one, name, person, pack, unitLabel, inBase, units, products, orders, lots, lines };
}
