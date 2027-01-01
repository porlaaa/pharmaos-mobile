// Lists and writes carry ids only. On a phone the shared table shows them as
// two-line UUIDs, so nobody can tell what is being approved or received. This is
// the book of names behind purchasing.ts, receiving.ts, stock.ts and dispensing.ts,
// with the number and date formats they share. It can go once the API returns names itself.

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
  /** What to ask the API for when these words are typed above the list. */
  search?: (words: string) => Promise<string>;
};

export const LARGEST_PAGE = 500;
const FEW = 20; // More missing names than this are read in pages, not one by one.
const FRESH_MS = 60000; // Other people add products too.
// These lists grow without end, and the newest rows are the ones asked about.
const RECENT: Record<string, number> = { batches: 100, purchases: 100 };
const NAME_WAIT_MS = 4000; // Names are a help. They must not hold up a list.

/** Waits for names, but not for long. Those that fail are left out. */
export async function waitBriefly(names: Promise<unknown>[], ms = NAME_WAIT_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.allSettled(names), new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

export const isId = (value: unknown) =>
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

/** 2026-12-29T11:30:00Z → 29 ธ.ค. 2569 18:30, in Thai time whatever the phone says. */
export function thaiTime(moment: string) {
  const local = new Date(new Date(moment).getTime() + 7 * 3600000).toISOString();
  return thaiDate(local.slice(0, 10)).replace(/ \(.*/, "") + " " + local.slice(11, 16);
}

export type Fact = [label: string, value: string];
export const SENT_BEFORE: Fact = [
  "ส่งซ้ำ",
  "รอบก่อนอาจบันทึกไปแล้ว ถ้าข้อมูลเหมือนเดิม ระบบจะไม่บันทึกซ้ำ",
];

export type Lot = { id: string; product_id: string; lot: string; expires_on: string | null };
type Product = { name: string; ones: string[]; largest: Unit };
export type Names = ReturnType<typeof createNames>;
export function createNames({ get, can, employee, user, branches }: Access) {
  const names = new Map<string, string>();
  const units = new Map<string, Unit>();
  const products = new Map<string, Product>(); // In the order of their SKU.
  // What the units leave open: archived products, and which of several units of one
  // piece the stock is counted in.
  const registered = new Map<string, { name: string; base_unit: string }>();
  const orders = new Map<string, Row>();
  const lots = new Map<string, Lot>();
  const lines = new Map<string, Row>();
  const bills = new Map<string, string>(); // The sale of each line that was on the screen.
  const books = [names, units, products, registered, orders, lots];
  const loads = new Map<string, { at: number; answer: Promise<unknown> }>();

  // Every answer that passes teaches names, so most lookups need no request.
  const teach: Record<string, (row: Row) => unknown> = {
    suppliers: (row) => names.set(row.id, row.code + " · " + row.name),
    // Documents point to the user, requests to the employee.
    "admin/employees": (row) => names.set(row.id, row.name).set(row.user_id, row.name),
    "workspace/units": ({ id, product_id, name, unit, factor }) => {
      units.set(id, { name, unit, factor });
      const known = products.get(product_id), ones = known?.ones ?? [];
      products.set(product_id, {
        name,
        ones: Number(factor) === 1 ? [...ones, unit] : ones,
        largest: known && Number(known.largest.factor) > Number(factor) ? known.largest : { name, unit, factor },
      });
    },
    warehouses: (row) => {
      if (row.central) depot.id = row.id;
      const place = row.central
        ? "คลังกลาง"
        : branches.find((b) => b.branch_id === row.branch_id)?.name;
      names.set(row.id, row.code + (place ? " · " + place : ""));
    },
    purchases: (row) => orders.set(row.id, row),
    "purchases/lines": (row) => lines.set(row.id, row),
    batches: (row) => lots.set(row.id, row as Lot),
  };
  const depot: { id?: string } = {}; // There is one central warehouse at most.
  async function load(path: string, data?: Row): Promise<any> {
    // The list of warehouses needs the inventory scope. A buyer without it still
    // reads the branch's own warehouses with the workspace, and may order for them.
    if (path === "warehouses" && !can("inventory")) return (await load("workspace")).warehouses;
    const answer = await get(path, data);
    // This list is always whole. What it leaves out was archived.
    if (path === "workspace/units") [units, products].forEach((book) => book.clear());
    if (path === "workspace") {
      if (answer.employee) names.set(employee, answer.employee.name).set(user, answer.employee.name);
      answer.warehouses?.forEach(teach.warehouses);
    } else if (path === "pos/receipt") {
      for (const item of answer.items) bills.set(item.id, answer.sale.id);
    } else if (teach[path] && Array.isArray(answer)) answer.forEach(teach[path]);
    return answer;
  }
  // The API looks for these words in the whole row and gives the newest first. One row is
  // not enough: a newer document may have the id or number of this one in its texts.
  const mentioning = (path: string, words: string): Promise<Row[]> => load(path, { q: words, limit: LARGEST_PAGE });
  // A failed load is forgotten, so that the next view tries again.
  function once(key: string, task: () => Promise<unknown>) {
    const known = loads.get(key);
    if (known && Date.now() - known.at < FRESH_MS) return known.answer;
    const answer = task().catch((error) => {
      loads.delete(key);
      throw error;
    });
    loads.set(key, { at: Date.now(), answer });
    return answer;
  }
  /** Something got another name. The next view asks for all of them again. */
  function forget() {
    const own = names.get(user);
    for (const book of books) book.clear();
    loads.clear();
    if (own) names.set(employee, own).set(user, own);
  }
  /** Loads the names that are still unknown: the list, then what it left out. */
  async function need(path: string, ids: (string | undefined)[]) {
    const missing = () => ids.filter((id): id is string => !!id && !books.some((book) => book.has(id)));
    const whole = path === "workspace/units"; // The only list without pages.
    if (missing().length)
      await once(path, () => load(path, whole ? undefined : { limit: RECENT[path] ?? LARGEST_PAGE }));
    if (whole) {
      const left = missing();
      if (left.length) await once(path + left, () => load(path));
      return;
    }
    for (let offset = 0, full = true; full && missing().length > FEW; offset += LARGEST_PAGE) {
      const page = await once(path + offset, () => load(path, { limit: LARGEST_PAGE, offset }));
      full = (page as Row[]).length === LARGEST_PAGE;
    }
    await Promise.all(missing().map((id) => once(path + id, () => mentioning(path, id))));
  }
  /** Names and base units of products. The register still knows the archived ones. */
  async function needProducts(ids: (string | undefined)[]) {
    await need("workspace/units", ids);
    const open = [...new Set(ids)].filter((id): id is string => !!id && !baseUnit(id)).slice(0, FEW);
    await Promise.allSettled(
      open.map((id) =>
        once("products/detail" + id, async () => registered.set(id, (await load("products/detail", { id })).product)),
      ),
    );
  }
  async function one(path: string, id: string) {
    const row = (await mentioning(path, id)).find((candidate) => candidate.id === id);
    if (!row) throw Error("ไม่พบเอกสารนี้แล้ว กรุณาเปิดรายการใหม่");
    return row;
  }

  const name = (id: string, unknown = short) => names.get(id) ?? unknown(id);
  const productName = (id: string, unknown = short) =>
    products.get(id)?.name ?? registered.get(id)?.name ?? unknown(id);
  const baseUnit = (id: string) => {
    const ones = products.get(id)?.ones;
    return ones?.length === 1 ? ones[0] : registered.get(id)?.base_unit;
  };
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
    plain(quantity) + " " + (baseUnit(product_id) ?? "หน่วยฐาน");

  /** The same amount in the largest pack: เท่ากับ 0.03 × กล่อง (100 หน่วยฐาน). */
  const inPacks = (quantity: string, product_id: string) => {
    const largest = products.get(product_id)?.largest;
    if (!largest || Number(largest.factor) <= 1) return "";
    return "เท่ากับ " + plain((Number(quantity) / Number(largest.factor)).toFixed(4)) + " × " + pack(largest);
  };

  return {
    load, once, mentioning, need, needProducts, one, forget, name, productName, baseUnit, person, pack, unitLabel,
    inBase, inPacks, units, products, orders, lots, lines, bills, depot,
  };
}
