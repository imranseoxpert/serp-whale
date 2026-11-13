// electron-builder afterPack hook: copy the Next.js standalone server (with its node_modules) into the app's resources.
const fs = require("node:fs");
const path = require("node:path");

exports.default = async function afterPack(context) {
  const { appOutDir, electronPlatformName, packager } = context;
  const resources = electronPlatformName === "darwin"
    ? path.join(appOutDir, `${packager.appInfo.productFilename}.app`, "Contents", "Resources")
    : path.join(appOutDir, "resources");
  const src = path.join(packager.projectDir, ".next", "standalone");
  const dest = path.join(resources, "server");
  if (!fs.existsSync(path.join(src, "server.js"))) throw new Error("Missing .next/standalone/server.js; run `npm run desktop:build` first");
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, { recursive: true, verbatimSymlinks: false, dereference: true });
  // keep only the SQLite prebuild for the target platform/arch to save space
  const arch = { 1: "x64", 3: "arm64" }[context.arch] || process.arch;
  const plat = electronPlatformName === "darwin" ? "darwin" : electronPlatformName === "win32" ? "win32" : "linux";
  const pb = path.join(dest, "node_modules", "better-sqlite3", "prebuilds");
  if (fs.existsSync(pb)) for (const f of fs.readdirSync(pb)) if (f !== `${plat}-${arch}.node`) fs.rmSync(path.join(pb, f));
  console.log(`  • copied server into ${dest} (sqlite ${plat}-${arch})`);
};
