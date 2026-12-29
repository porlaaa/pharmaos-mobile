const key = "pharmaos.organization";

export function recallOrganization() {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function rememberOrganization(id: string) {
  try {
    localStorage.setItem(key, id);
  } catch {
    // Storage can be unavailable in a private window.
  }
}
