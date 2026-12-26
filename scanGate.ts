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
