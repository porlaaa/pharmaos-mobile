import type { Question } from "./Confirm";
import type { Choice } from "./Picker";
import { createNames, isId, trim, type Access, type List, type Row } from "./names";
import { createPurchasing } from "./purchasing";
import { createReceiving } from "./receiving";
import { createStock } from "./stock";

// Sits between the shared pages and the API: puts names in the lists and has a
// review ready before anything is stored. What they say about orders, deliveries
// and stock is written in purchasing.ts, receiving.ts and stock.ts. Ids that later
// requests need (row id, status, request bodies) are never changed.

const NAME_WAIT_MS = 4000; // Names are a help. They must not hold up a list.
// Requests to these change the names of goods, suppliers, places and people.
const REGISTERS = /^(products|units|suppliers|warehouses|admin)\b/;

export function createPages(access: Access) {
  const book = createNames(access);
  const purchasing = createPurchasing(book, access);
  const receiving = createReceiving(book, access);
  const stock = createStock(book, access);
  const lists: Record<string, List> = { ...purchasing.lists, ...receiving.lists, ...stock.lists };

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

  /** Drops lines that were added to a form but never filled in. */
  const tidy = (path: string, data: Row) => stock.tidy(path, purchasing.tidy(path, data));

  // What the user is about to commit to. Undefined means nothing to review.
  // `again` is true when this very request was sent before and got no answer.
  const review = async (path: string, data: Row, again: boolean): Promise<Question | undefined> =>
    (await purchasing.review(path, data, again)) ??
    (await receiving.review(path, data, again)) ??
    stock.review(path, data, again);

  /** What the searchable list offers, with full names for packs and lots. The page may hold only a part. */
  async function choices(offered: Choice[], partly: boolean): Promise<Choice[]> {
    const named = offered.map(([id, text]): Choice => [id, book.unitLabel(id) ?? stock.lotLabel(id) ?? text]);
    if (!partly) return named;
    // A search among the first products would say that the others do not exist.
    // The units name them all, and the page can find the one that is chosen.
    await book.once("workspace/units", () => book.load("workspace/units")).catch(() => {});
    const { products } = book, known = new Set(offered.map(([id]) => id));
    if (!offered.some(([id]) => products.has(id))) return named;
    const others = Array.from(products, ([id, { name }]): Choice => [id, name]).filter(([id]) => !known.has(id));
    return [...named, ...others];
  }
  /** To be called after every request that stored something. */
  const stored = (path: string) => {
    if (REGISTERS.test(path)) book.forget();
  };
  return { read, review, tidy, choices, stored };
}
