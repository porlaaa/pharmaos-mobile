/** Synchronous event gate: same code stays blocked until another code or new scan session.
 * A per-code cooldown also prevents alternating frames containing multiple labels.
 */
export function createScanGate(cooldownMs = 2000) {
  let last = "";
  const seen = new Map<string, number>();
  return {
    reset() {
      last = "";
      seen.clear();
    },
    /** Lets the last code be scanned again, once the cooldown has passed. */
    release(now = Date.now()) {
      seen.set(last, now);
      last = "";
    },
    accept(code: string, now = Date.now()) {
      if (!code || last === code) return false;
      const at = seen.get(code);
      if (at !== undefined && now - at < cooldownMs) return false;
      last = code;
      for (const [key, time] of seen)
        if (now - time >= cooldownMs) seen.delete(key);
      seen.set(code, now);
      return true;
    },
  };
}

/** iOS reports a UPC-A label as EAN-13 without its leading zero. The API checks
 * the number of digits against the type.
 */
export function symbology(code: string, type: string) {
  return type === "ean13" && code.length === 12 ? "upc_a" : type;
}
