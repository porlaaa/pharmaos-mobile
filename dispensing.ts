import type { Question } from "./Confirm";
import { plain, scaled, SENT_BEFORE, short, thaiTime, unscaled, type Names, type Row } from "./names";

// Medicine in a parked bill that waits for a pharmacist. The page names it without its
// pack, and sends no more than the id of the line. There is no way to take an approval
// back, so it is reviewed like every other step that is final.

const PLACES = 12; // Quantities and factors have 6 decimals each.

export function createDispensing({ load, need, needProducts, pack, inBase, units, bills }: Names) {
  async function review(path: string, data: Row, again: boolean): Promise<Question | undefined> {
    if (path !== "medicine/approve") return;
    const sale_id = bills.get(data.item_id);
    if (!sale_id) throw Error("ไม่พบบิลของยานี้ กรุณาเปิดบิลใหม่");
    const { sale, items } = await load("pos/receipt", { sale_id });
    // `again`: the first try may have been stored before the bill was sold.
    if (!again && sale.status !== "suspended")
      throw Error("บิลนี้ไม่ได้พักไว้แล้ว อาจขายไปแล้ว กรุณาเปิดรายการใหม่");
    const { name, unit_id, product_id, quantity, factor } = items.find((item: Row) => item.id === data.item_id);
    await Promise.all([need("workspace/units", [unit_id]), needProducts([product_id])]);
    const unit = units.get(unit_id)?.unit ?? "หน่วย"; // Archived products are not listed.
    return {
      title: "ตรวจก่อนอนุมัติจ่ายยา",
      facts: [
        ["เลขที่บิล", short(sale.number)],
        ["พักบิลเมื่อ", thaiTime(sale.created_at)],
        ["เลขอ้างอิงใบสั่งยา", data.prescription_ref || "ไม่ได้ใส่"],
        again ? SENT_BEFORE : ["เมื่ออนุมัติ", "ถอนไม่ได้ และแก้ไขหรือเพิ่มเลขใบสั่งยาภายหลังไม่ได้"],
      ],
      lines: [{
        name,
        detail: [plain(quantity) + " × " + pack({ name, unit, factor })],
        amount: inBase(unscaled(scaled(quantity, 6) * scaled(factor, 6), PLACES), product_id),
      }],
      confirm: "อนุมัติจ่ายยา",
      cancel: "ยังไม่อนุมัติ",
    };
  }
  return { review };
}
