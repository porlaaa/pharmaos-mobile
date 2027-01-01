import type { Question } from "./Confirm";
import type { Choice, Picking } from "./Picker";
import { createDispensing } from "./dispensing";
import { createNames, isId, LARGEST_PAGE, trim, waitBriefly, type Access, type List, type Row } from "./names";
import { createPurchasing } from "./purchasing";
import { createReceiving } from "./receiving";
import { createStock } from "./stock";

// Sits between the shared pages and the API: puts names in the lists and has a
// review ready before anything is stored. What they say about orders, deliveries,
// stock and medicine is written in purchasing.ts, receiving.ts, stock.ts and
// dispensing.ts. Ids that later requests need (row id, status, request bodies) are
// never changed.

// Requests to these change the names of goods, suppliers, places and people.
const REGISTERS = /^(products|units|suppliers|warehouses|admin)\b/;

export function createPages(access: Access) {
  const book = createNames(access);
  const stock = createStock(book, access);
  const purchasing = createPurchasing(book, access);
  const receiving = createReceiving(book, access, stock.shelf);
  const dispensing = createDispensing(book);
  const lists: Record<string, List> = { ...purchasing.lists, ...receiving.lists, ...stock.lists };

  async function read(path: string, data?: Row) {
    const view = data?.offset !== undefined ? "#tab" : isId(data?.q) ? "#scan" : "";
    const list = lists[path + view] ?? lists[path];
    const asked = list?.search && data?.q ? { ...data, q: await list.search(String(data.q)) } : data;
    const rows = await (path === "inventory/balances" ? stock.balances(asked!) : book.load(path, asked));
    // The page offers the size of a scanned pack as the quantity to receive.
    if (path === "products/scan" && rows.product)
      return { ...rows, product: { ...rows.product, factor: trim(rows.product.factor) } };
    if (!list || !Array.isArray(rows) || !rows.length) return rows;
    if (list.names) await waitBriefly(list.names(rows));
    return rows.map(list.show);
  }

  /** Drops lines that were added to a form but never filled in. */
  const tidy = (path: string, data: Row) => stock.tidy(path, purchasing.tidy(path, data));

  // What the user is about to commit to. Undefined means nothing to review.
  // `again` is true when this very request was sent before and got no answer.
  const review = async (path: string, data: Row, again: boolean): Promise<Question | undefined> =>
    (await purchasing.review(path, data, again)) ??
    (await receiving.review(path, data, again)) ??
    (await dispensing.review(path, data, again)) ??
    stock.review(path, data, again);

  /** What the searchable list offers, with full names for packs and lots. */
  const choices = (offered: Choice[]) =>
    offered.map(([id, text]): Choice => [id, book.unitLabel(id) ?? stock.lotLabel(id) ?? text]);
  // The page loads only the start of a long list. A search among the first products would
  // say that the others do not exist. The units name them all, and the page can find the
  // one that is chosen. Of the other lists nobody here knows what comes after a full page.
  async function allChoices(offered: Choice[]): Promise<Pick<Picking, "choices" | "rest">> {
    const loaded = await book.once("workspace/units", () => book.load("workspace/units")).then(() => true, () => false);
    const { products } = book, known = new Set(offered.map(([id]) => id));
    const ofProducts = offered.some(([id]) => products.has(id));
    const others = Array.from(ofProducts ? products : [], ([id, { name }]): Choice => [id, name]);
    return {
      choices: [...choices(offered), ...others.filter(([id]) => !known.has(id))],
      rest: loaded && (ofProducts || offered.length < LARGEST_PAGE) ? undefined : "missing",
    };
  }
  /** To be called after every request that stored something. */
  const stored = (path: string) => {
    if (REGISTERS.test(path)) book.forget();
  };
  return { read, review, tidy, choices, allChoices, stored };
}
