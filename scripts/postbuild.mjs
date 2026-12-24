import fs from "node:fs";
import path from "node:path";

const cliPath = path.resolve("dist/cli.js");
if (process.platform !== "win32" && fs.existsSync(cliPath)) {
  fs.chmodSync(cliPath, 0o755);
}
