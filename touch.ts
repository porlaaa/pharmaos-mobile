// Runs inside the shared pages, on phones only (see build.mjs). It knows about
// dialogs, forms and selects, never about a module, so it also serves pages that
// are added later. Without it the pages still work the way they do on the web.
{
  const LONG_LIST = 12; // Shorter lists are quicker in the system menu.
  const TAP_SLOP = 10;
  const FORM = '[role="dialog"] form';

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
  window.addEventListener("message", (event) => {
    if (window.parent !== window && event.source !== window.parent) return;
    waiting.get(event.data?.id)?.(event.data.value);
    waiting.delete(event.data?.id);
    // Android's Back button. Escape closes the top dialog, as it does on the web.
    if (event.data?.id === "back")
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });

  // Long selects open as a searchable native list.
  let picking = false;
  async function pick(select: HTMLSelectElement) {
    if (picking) return;
    picking = true;
    (document.activeElement as HTMLElement | null)?.blur(); // Put the keyboard away.
    const value = await send("pick", {
      title: select.getAttribute("aria-label") ?? "เลือกรายการ",
      selected: select.value,
      choices: Array.from(select.options)
        .filter((option) => !option.disabled && (option.value || select.value))
        .map((option) => [option.value, option.value ? option.text : "ไม่เลือก"]),
    });
    picking = false;
    // Like the system menu: choosing the same entry is not a change.
    if (typeof value !== "string" || value === select.value || !select.isConnected) return;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const longSelect = (event: Event) => {
    const select = (event.target as Element).closest?.("select");
    return select && !select.matches(":disabled") && select.options.length > LONG_LIST ? select : null;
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

  // Tell the app while a form holds work, so that leaving can be confirmed.
  let unsaved = false;
  function report(open: boolean) {
    if (open !== unsaved) void send("unsaved", { open: (unsaved = open) });
  }
  const edited = (event: Event) => {
    if ((event.target as Element).closest?.(FORM)) report(true);
  };
  window.addEventListener("input", edited, true);
  window.addEventListener("change", edited, true);
  window.addEventListener("click", (event) => {
    const button = (event.target as Element).closest?.("button");
    if (!button?.form?.matches(FORM)) return;
    // Scans and added lines fill a form without an input event.
    if (button.type === "button") report(true);
    // A line added by mistake cannot be removed, and its required fields would
    // block the form. The app leaves blank lines out of the order.
    else
      button.form.querySelectorAll('.linebox:has([name^="items."])').forEach((line, index) => {
        const fields = Array.from(line.querySelectorAll<HTMLInputElement | HTMLSelectElement>("select, input"));
        const blank = index > 0 && fields.every((field) => !field.value);
        for (const field of fields) field.required = !blank;
      });
  }, true);
  let dialog = false;
  new MutationObserver(() => {
    const open = !!document.querySelector('[role="dialog"]');
    if (open !== dialog) void send("dialog", { open: (dialog = open) });
    if (unsaved && !document.querySelector(FORM)) report(false);
  }).observe(document.body, { childList: true, subtree: true });

  window.addEventListener("pointerdown", (event) => {
    // A thumb easily lands beside a form. Then only its own buttons close it.
    if (unsaved && (event.target as Element).closest?.(".overlay")) event.stopImmediatePropagation();
    for (const input of document.querySelectorAll<HTMLInputElement>('input[type="number"]'))
      input.inputMode = "decimal";
  }, true);
}
