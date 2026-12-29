// Runs inside the shared pages, on phones only (see build.mjs). It knows about
// dialogs, forms and selects, never about a module, so it also serves pages that
// are added later. Without it the pages still work the way they do on the web.
{
  const LONG_LIST = 12; // Shorter lists are quicker in the system menu.
  const CUT_LIST = 100; // The pages load no more products than this.
  const TAP_SLOP = 10;
  const LOAD_MS = 8000;
  const NOTE_MS = 5000;
  const DIALOG = '[role="dialog"]';
  const FORM = DIALOG + " form";
  const CLOSE = ".icon[aria-label='ปิด']";

  const waiting = new Map<string, (value: unknown) => void>();
  let sent = 0;
  function send(action: string, payload: object) {
    const id = "touch-" + ++sent;
    const body = JSON.stringify({ id, action, ...payload });
    const native = (window as { ReactNativeWebView?: { postMessage(text: string): void } }).ReactNativeWebView;
    if (native) native.postMessage(body);
    else window.parent.postMessage(body, "*");
    return new Promise<unknown>((resolve) => waiting.set(id, resolve));
  }
  /** Says something over the page. Its own messages cannot be used from here. */
  function tell(text: string) {
    const note = document.createElement("p");
    note.className = "touch-note";
    note.setAttribute("role", "alert");
    note.textContent = text;
    document.body.append(note);
    setTimeout(() => note.remove(), NOTE_MS);
  }
  window.addEventListener("message", (event) => {
    if (window.parent !== window && event.source !== window.parent) return;
    const { id, value, error } = event.data ?? {};
    if (waiting.has(id) && error) tell(String(error)); // Otherwise the button seems dead.
    waiting.get(id)?.(value);
    waiting.delete(id);
    if (id === "sent") settle(value);
    // Android's Back button is the ✕ of the top dialog. Escape would reach the
    // dialog below while the top one is still opening.
    if (id === "back")
      Array.from(document.querySelectorAll(DIALOG)).pop()?.querySelector<HTMLElement>(CLOSE)?.click();
  });

  // Long selects open as a searchable native list. The page loads the start of a
  // long list, and a field above the select finds the rest.
  const finderOf = (select: HTMLSelectElement) =>
    [select.previousElementSibling, select.closest("label")?.previousElementSibling?.querySelector("input")]
      .find((field): field is HTMLInputElement => field instanceof HTMLInputElement && /ค้นหา|SKU/.test(field.placeholder));
  // What `load` typed into such a field. It hides all other entries, which must
  // not keep anybody from choosing again.
  const typed = new WeakMap<HTMLInputElement, string>();
  const narrowed = (finder?: HTMLInputElement) => !!finder?.value && finder.value === typed.get(finder);
  const holds = (select: HTMLSelectElement, value: string) =>
    Array.from(select.options).some((option) => option.value === value);
  let picking = false;
  async function pick(select: HTMLSelectElement) {
    if (picking) return;
    picking = true;
    (document.activeElement as HTMLElement | null)?.blur(); // Put the keyboard away.
    const finder = finderOf(select);
    const picked = (await send("pick", {
      title: select.getAttribute("aria-label") ?? "เลือกรายการ",
      selected: select.value,
      partly: !!finder && (select.options.length > CUT_LIST || narrowed(finder)),
      choices: Array.from(select.options)
        .filter((option) => !option.disabled && (option.value || select.value))
        .map((option) => [option.value, option.value ? option.text : "ไม่เลือก"]),
    })) as { value: string; text: string } | undefined;
    // Like the system menu: choosing the same entry is not a change.
    if (picked && picked.value !== select.value) {
      if (finder) await load(select, finder, picked);
      if (select.isConnected && holds(select, picked.value)) {
        select.value = picked.value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      } else if (select.isConnected) tell("โหลดรายการที่เลือกไม่สำเร็จ กรุณาเลือกอีกครั้ง");
    }
    picking = false;
  }
  function type(finder: HTMLInputElement, text: string) {
    // React ignores a value that was set the usual way.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(finder, text);
    finder.dispatchEvent(new Event("input", { bubbles: true }));
  }
  /** Lets the page search for an entry that it has not loaded yet. */
  function load(select: HTMLSelectElement, finder: HTMLInputElement, { value, text }: { value: string; text: string }) {
    if (holds(select, value)) return;
    const before = finder.value, own = narrowed(finder);
    typed.set(finder, text);
    return new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => holds(select, value) && done());
      const timer = setTimeout(() => {
        // A search that failed leaves an empty list. Bring back the one from before it.
        typed.set(finder, own ? before : "");
        type(finder, before);
        done();
      }, LOAD_MS);
      function done() {
        observer.disconnect();
        clearTimeout(timer);
        resolve();
      }
      observer.observe(select, { childList: true });
      type(finder, text);
    });
  }
  const longSelect = (event: Event) => {
    const select = (event.target as Element).closest?.("select");
    return select && !select.matches(":disabled") && (select.options.length > LONG_LIST || narrowed(finderOf(select)))
      ? select
      : null;
  };
  // Cancelling the end of a tap keeps the system menu closed: the browser then
  // sends no mouse events and no focus. A scroll that starts on a select passes.
  let start = { x: 0, y: 0 };
  window.addEventListener("touchstart", ({ changedTouches: [touch] }) => {
    start = { x: touch.clientX, y: touch.clientY };
  }, { capture: true, passive: true });
  window.addEventListener("touchend", (event) => {
    const select = longSelect(event), [touch] = event.changedTouches;
    if (!select || Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > TAP_SLOP) return;
    event.preventDefault();
    void pick(select);
  }, { capture: true, passive: false });
  window.addEventListener("mousedown", (event) => {
    const select = longSelect(event);
    if (!select) return;
    event.preventDefault();
    void pick(select);
  }, true);

  // Tell the app what leaving would lose: forms that were filled in, and the cart of a
  // wholesale order. A bill that was put aside looks the same, but nothing can be
  // removed from it.
  const CART = ".cartline [aria-label='ลบ']";
  const drafts = new Set<Element>();
  const doubtful = new WeakSet<Element>(); // Sent without an answer, so maybe stored.
  const openCart = () => document.querySelector(CART)?.closest(".cartline")?.parentElement;
  let told = "";
  function report() {
    const cart = openCart(), work = [...drafts, ...(cart ? [cart] : [])];
    const state = { form: !!drafts.size, cart: !!cart, doubt: work.some((item) => doubtful.has(item)) };
    if (told === JSON.stringify(state)) return;
    told = JSON.stringify(state);
    void send("unsaved", state);
  }
  let lastSent: Element | undefined;
  window.addEventListener("submit", ({ target }) => {
    if ((target as Element).matches(FORM)) lastSent = target as Element;
  }, true);
  /** What became of the work that was sent last. */
  function settle(outcome: unknown) {
    const work = lastSent?.isConnected ? lastSent : openCart();
    if (!work) return;
    // The page keeps a stored form open until all of its lists are fresh.
    if (outcome === "stored") drafts.delete(work);
    if (outcome === "unknown") {
      doubtful.add(work);
      if (work === lastSent) drafts.add(work); // Not every form has something to fill in.
    } else doubtful.delete(work);
    report();
  }
  const edited = (event: Event) => {
    const form = (event.target as Element).closest?.(FORM);
    if (form) drafts.add(form);
    report();
  };
  // One dialog can lie on top of another. Only its own work is lost with it.
  let asking = false, agreed = false;
  // The ✕, and "ยกเลิก" right beside the button that saves.
  const closes = (button: HTMLButtonElement) =>
    button.matches(CLOSE) || (button.form?.matches(FORM) && button.textContent === "ยกเลิก");
  const draftsIn = (dialog: Element) => Array.from(drafts).filter((form) => dialog.contains(form));
  async function askToClose(cross: HTMLElement) {
    if (asking) return;
    asking = true;
    const doubt = draftsIn(cross.closest(DIALOG)!).some((form) => doubtful.has(form));
    agreed = (await send("discard", { doubt })) === true;
    asking = false;
    if (agreed) cross.click();
    agreed = false;
  }
  window.addEventListener("input", edited, true);
  window.addEventListener("change", edited, true);
  window.addEventListener("click", (event) => {
    const button = (event.target as Element).closest?.("button");
    if (button && closes(button) && !agreed && draftsIn(button.closest(DIALOG)!).length) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return void askToClose(button);
    }
    if (!button?.form?.matches(FORM)) return;
    // Scans and added lines fill a form without an input event.
    if (button.type === "button") {
      drafts.add(button.form);
      report();
    }
    // A line added by mistake cannot be removed, and its required fields would
    // block the form. The app leaves blank lines out. An order has at least one
    // line, while all lines of `additional` come on top of the first lot.
    else
      for (const [name, least] of [["items", 1], ["additional", 0]] as const)
        button.form.querySelectorAll(`.linebox:has([name^="${name}."])`).forEach((line, index) => {
          // Words left in a search field, which has no name, are not part of the line.
          const fields = Array.from(line.querySelectorAll<HTMLInputElement | HTMLSelectElement>("select, input[name]"));
          const blank = index >= least && fields.every((field) => !field.value);
          for (const field of fields) {
            if (field.required) field.dataset.needed = ""; // Not every field is.
            if ("needed" in field.dataset) field.required = !blank;
          }
        });
  }, true);
  let dialog = false;
  new MutationObserver(() => {
    const open = !!document.querySelector(DIALOG);
    if (open !== dialog) void send("dialog", { open: (dialog = open) });
    drafts.forEach((form) => form.isConnected || drafts.delete(form));
    report();
  }).observe(document.body, { childList: true, subtree: true });

  window.addEventListener("pointerdown", (event) => {
    // A thumb easily lands beside a form. Then only its own buttons close it.
    if (drafts.size && (event.target as Element).closest?.(".overlay")) event.stopImmediatePropagation();
    for (const input of document.querySelectorAll<HTMLInputElement>("input")) {
      if (input.type === "number") input.inputMode = "decimal";
      if (input.type !== "text" || !input.form) continue;
      // LOT and document numbers have to stay as printed on the box. A phone
      // would correct them and start them with one capital.
      input.setAttribute("autocorrect", "off");
      input.setAttribute("spellcheck", "false");
      const lot = /LOT|ล็อต/.test(input.labels?.[0]?.textContent ?? "");
      input.setAttribute("autocapitalize", lot ? "characters" : "off");
    }
  }, true);
}
