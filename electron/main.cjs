// SERP Whale desktop shell: starts the bundled Next.js server and shows it in a window.
const { app, BrowserWindow, shell, dialog, Menu } = require("electron");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");

let win = null;
let serverUrl = null;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

function waitFor(url, timeoutMs = 60000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      http.get(url, (res) => { res.resume(); resolve(); }).on("error", () => {
        if (Date.now() - start > timeoutMs) reject(new Error("Server did not start within 60 seconds"));
        else setTimeout(tick, 300);
      });
    };
    tick();
  });
}

async function startServer() {
  const port = await freePort();
  const dataDir = path.join(app.getPath("userData"), "data");
  process.env.PORT = String(port);
  process.env.HOSTNAME = "127.0.0.1";
  process.env.NODE_ENV = "production";
  process.env.SEO_FORGE_DATA_DIR = dataDir;
  const serverDir = app.isPackaged ? path.join(process.resourcesPath, "server") : path.join(__dirname, "..", ".next", "standalone");
  process.chdir(serverDir);
  require(path.join(serverDir, "server.js"));
  serverUrl = `http://127.0.0.1:${port}`;
  await waitFor(`${serverUrl}/api/workspaces`);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 1024, minHeight: 640,
    title: "SERP Whale", backgroundColor: "#f6f7f9", show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once("ready-to-show", () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(serverUrl)) return { action: "allow" };
    shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(serverUrl)) { e.preventDefault(); shell.openExternal(url); } });
  win.loadURL(serverUrl);
}

function buildMenu() {
  const template = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
    { role: "fileMenu" }, { role: "editMenu" },
    { label: "View", submenu: [{ role: "reload" }, { role: "forceReload" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
    { role: "windowMenu" },
    { label: "Help", submenu: [
      { label: "Open data folder", click: () => shell.openPath(path.join(app.getPath("userData"), "data")) },
      { label: "Open in browser", click: () => serverUrl && shell.openExternal(serverUrl) },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    buildMenu();
    try { await startServer(); createWindow(); }
    catch (e) { dialog.showErrorBox("SERP Whale could not start", String(e && e.stack || e)); app.quit(); }
  });
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0 && serverUrl) createWindow(); });
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
}
