const { execFileSync } = require("node:child_process");
execFileSync(
  process.execPath,
  [
    require.resolve("expo/bin/cli"),
    "export",
    "--platform",
    "web",
    "--output-dir",
    "dist-test",
    "--max-workers",
    "2",
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      EXPO_NO_DOTENV: "1",
      EXPO_PUBLIC_API_BASE: "http://127.0.0.1:35173/api/v1",
      EXPO_PUBLIC_ORG_ID: "",
    },
  },
);
