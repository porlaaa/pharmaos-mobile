import { File, Paths } from "expo-file-system";

// Only the organization ID is kept because it is not a credential. Tokens,
// user names and passwords stay in memory.
// The file is opened on demand so that a storage fault cannot stop the app from
// starting.
const organizationFile = () => new File(Paths.document, "organization.txt");

export function recallOrganization() {
  try {
    const file = organizationFile();
    return file.exists ? file.textSync() : "";
  } catch {
    return "";
  }
}

export function rememberOrganization(id: string) {
  try {
    organizationFile().writeSync(id);
  } catch {
    // Signing in still works. The ID has to be typed again next time.
  }
}
