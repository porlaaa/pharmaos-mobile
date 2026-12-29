import { Platform } from "react-native";
import { randomUUID } from "expo-crypto";

const base = (process.env.EXPO_PUBLIC_API_BASE ?? "").replace(/\/$/, "");
export const organization = process.env.EXPO_PUBLIC_ORG_ID ?? "";

type Tokens = { access_token: string; refresh_token: string };
export type Branch = { branch_id: string; name: string; code: string };
type Profile = { user: string; employee: string; permissions: string[]; branches: Branch[] };
export type Category = { id: string; name: string };
export type Draft = {
  name: string;
  sku: string;
  base_unit: string;
  category_id: string;
  barcode?: string;
  medicine: boolean;
};
export type Product = Draft & { id: string };

const errors: Record<string, string> = {
  image_upload_not_ready:
    "เซิร์ฟเวอร์ยังไม่ได้เปิดสิทธิ์บันทึกรูปภาพ กรุณาติดต่อผู้ดูแล หรือลบรูปก่อนบันทึกสินค้า",
  vision_not_configured: "ยังไม่ได้ตั้งค่า AI บนเซิร์ฟเวอร์",
  vision_unavailable: "AI ไม่พร้อมหรืออ่านฉลากไม่ได้ กรุณากรอกเอง",
  invalid_barcode: "รูปแบบบาร์โค้ดหรือเลขตรวจสอบไม่ถูกต้อง",
  invalid_credentials: "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง",
  invalid_input: "ตรวจสอบข้อมูลและความยาวของแต่ละช่อง",
  duplicate_barcode: "บาร์โค้ดนี้มีในทะเบียนแล้ว กรุณาสแกนใหม่",
  duplicate: "รหัสสินค้าหรือบาร์โค้ดซ้ำ กรุณาค้นหาสินค้าเดิม",
  branch_denied: "ไม่มีสิทธิ์ใช้งานสาขานี้",
  over_receipt: "จำนวนรับเกินยอดค้างรับของใบสั่งซื้อ",
  expired_receipt: "วันหมดอายุถึงกำหนดแล้ว ไม่สามารถรับเข้าสต็อกได้",
  lot_conflict: "ข้อมูล LOT ต้นทุน วันหมดอายุ หรือสถานะเรียกคืนไม่ตรงกัน",
  unit_precision: "จำนวนหน่วยฐานไม่อยู่ในช่วงหรือความละเอียดที่รองรับ",
  forbidden: "ไม่มีสิทธิ์ทำรายการนี้",
  idempotency_conflict: "คำขอเดิมมีข้อมูลต่างกัน กรุณาตรวจสอบสินค้า",
  business_rule: "กรุณาตรวจสอบหมวดหมู่และข้อมูลสินค้า",
};
export const sessionEnded =
  "เซสชันหมดอายุ หรือมีการออกจากระบบทุกเครื่อง กรุณาเข้าสู่ระบบอีกครั้ง";
// Rate limiters and gateways reply without one of the codes above.
function statusMessage(status: number) {
  if (status === 429) return "มีการใช้งานถี่เกินไป กรุณารอประมาณ 1 นาทีแล้วลองใหม่";
  if (status >= 500) return "ระบบขัดข้องชั่วคราว กรุณารอสักครู่แล้วลองอีกครั้ง";
  return "ทำรายการไม่สำเร็จ กรุณาลองใหม่";
}
export class ApiError extends Error {
  constructor(
    readonly status: number,
    code = "",
    readonly details: object = {},
  ) {
    super(errors[code] ?? statusMessage(status));
  }
}
async function request<T>(
  path: string,
  body?: object,
  headers: Record<string, string> = {},
  method = body ? "POST" : "GET",
): Promise<T> {
  if (
    !/^https:\/\/[a-z0-9.-]+(:\d+)?\/api\/v1$/i.test(base) &&
    !(
      Platform.OS === "web" &&
      base === "http://127.0.0.1:35173/api/v1" &&
      window.location.origin + "/api/v1" === base
    )
  )
    throw new Error("ตรวจสอบที่อยู่ HTTPS ของ PharmaOS API");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18000);
  try {
    const response = await fetch(base + "/" + path, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    // Rate limits and gateway errors arrive as plain text or HTML. Keep their
    // status instead of reporting an unreadable body as a network fault.
    const result = await response.json().catch(() => undefined);
    if (!response.ok)
      throw new ApiError(response.status, result?.error, result ?? undefined);
    if (result === undefined) throw new Error("Unreadable response");
    return result;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (path === "health/ready")
      throw new Error(
        "ยังไม่ได้ส่งรหัสผ่าน เชื่อมต่อ " +
          base +
          " ไม่ได้ ตรวจสอบ Wi-Fi และความเชื่อถือใบรับรอง HTTPS",
      );
    if (path === "auth/login" || path === "auth/me")
      throw new Error("ไม่ได้รับผลเข้าสู่ระบบจาก API กรุณาตรวจสอบการเชื่อมต่อแล้วลองใหม่");
    throw new Error("ยังยืนยันผลไม่ได้ ตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง");
  } finally {
    clearTimeout(timer);
  }
}

// Each login owns its tokens and retry state. Concurrent calls share one refresh.
export async function login(org_id: string, subject: string, password: string) {
  if (__DEV__ && Platform.OS !== "web") {
    const health = await request<{ status: string }>("health/ready");
    if (health.status !== "ready") throw new Error("ระบบยังไม่พร้อม กรุณาลองอีกครั้ง");
  }
  let tokens = await request<Tokens>("auth/login", {
    org_id,
    subject,
    password,
  });
  let refreshing: Promise<void> | undefined;
  async function call<T>(
    path: string,
    branch?: string,
    body?: object,
    key?: string,
    method?: string,
  ) {
    const sent = tokens;
    const send = () =>
      request<T>(
        path,
        body,
        {
          Authorization: "Bearer " + tokens.access_token,
          ...(branch && { "X-Branch-Id": branch }),
          ...(key && { "Idempotency-Key": key }),
        },
        method,
      );
    try {
      return await send();
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) throw e;
      if (sent === tokens)
        await (refreshing ??= request<Tokens>("auth/refresh", {
          org_id,
          refresh_token: tokens.refresh_token,
        })
          .then((next) => {
            tokens = next;
          })
          .finally(() => {
            refreshing = undefined;
          }));
      return send();
    }
  }
  let profile = await call<Profile>("auth/me");
  const retries = new Map<string, string>();
  return {
    get permissions() {
      return profile.permissions;
    },
    get branches() {
      return profile.branches;
    },
    get profile() {
      return profile;
    },
    async refreshProfile() {
      profile = await call<Profile>("auth/me");
      return profile;
    },
    async management(
      branch: string,
      path: string,
      method: string,
      data: Record<string, unknown> = {},
      key: string,
    ) {
      if (!profile.branches.some((b) => b.branch_id === branch))
        throw new Error("ไม่มีสิทธิ์สาขา");
      const query = Object.entries(data)
        .filter(([, v]) => v != null)
        .map(
          ([k, v]) =>
            encodeURIComponent(k) + "=" + encodeURIComponent(String(v)),
        )
        .join("&");
      return call(
        path + (method === "GET" && query ? "?" + query : ""),
        branch,
        method === "GET" ? undefined : data,
        key,
        method,
      );
    },
    products(branch: string, search: string, offset: number) {
      const q = search ? "&q=" + encodeURIComponent(search) : "";
      return call<Product[]>("products?limit=30&offset=" + offset + q, branch);
    },
    async categories(branch: string) {
      const rows: Category[] = [];
      for (;;) {
        const page = await call<Category[]>(
          "categories?limit=500&offset=" + rows.length,
          branch,
        );
        rows.push(...page);
        if (page.length < 500) return rows;
      }
    },
    async create(branch: string, draft: Draft) {
      const fingerprint = JSON.stringify([branch, draft]);
      const key = retries.get(fingerprint) ?? randomUUID();
      retries.set(fingerprint, key);
      const saved = await call<Product>("products", branch, draft, key);
      retries.delete(fingerprint);
      return saved;
    },
    logout: () => call("auth/logout", undefined, {}),
  };
}
export type Session = Awaited<ReturnType<typeof login>>;
