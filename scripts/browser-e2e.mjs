// 无头 Chrome/Edge 真实浏览器 E2E：登录、建房、开局选将、进入牌桌并截图（独立临时用户目录，不触碰日常浏览器）
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.GZ_URL || "http://127.0.0.1:18443/";
const accessCode = process.env.ACCESS_CODE;
if (!accessCode) throw new Error("ACCESS_CODE env required");

const outDir = process.env.SCREENSHOT_DIR || path.join(os.tmpdir(), "sgz-shots");
fs.mkdirSync(outDir, { recursive: true });

const chromePath = process.env.CHROME_BIN || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sgz-chrome-profile-"));
const port = 19229;

const proc = spawn(chromePath, [
  "--headless=new",
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${userDataDir}`,
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-gpu",
  "--window-size=1280,900",
  "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });

let stderrBuf = "";
proc.stderr.on("data", d => { stderrBuf += d.toString(); });

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getPageTarget() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      const page = list.find(t => t.type === "page");
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(150);
  }
  throw new Error("Chrome CDP endpoint did not come up: " + stderrBuf.slice(-500));
}

const wsUrl = await getPageTarget();
const ws = new WebSocket(wsUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let nextId = 1;
const pendingCalls = new Map();
const runtimeErrors = [];
const consoleErrors = [];

ws.onmessage = ev => {
  const msg = JSON.parse(String(ev.data));
  if (msg.id && pendingCalls.has(msg.id)) {
    const { resolve, reject } = pendingCalls.get(msg.id);
    pendingCalls.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  } else if (msg.method === "Runtime.exceptionThrown") {
    runtimeErrors.push(JSON.stringify(msg.params.exceptionDetails).slice(0, 500));
  } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
    consoleErrors.push(JSON.stringify(msg.params.args).slice(0, 400));
  }
};

function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pendingCalls.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evalJs(expression) {
  const r = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error("eval exception: " + JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result?.value;
}

async function waitEval(expr, timeoutMs = 15000, label = expr) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await evalJs(expr);
    if (v) return v;
    await sleep(250);
  }
  throw new Error(`waitEval timeout: ${label}`);
}

async function viewport(width, height, touch = true) {
  await cdp("Emulation.setTouchEmulationEnabled", { enabled: touch });
  await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: touch });
  await evalJs("window.scrollTo(0, 0)");
  await sleep(220);
}

async function checkOrientation(portrait) {
  const visible = await evalJs(`[".rotate-notice", ".board-page"].map(s => !!document.querySelector(s)?.getClientRects().length)`);
  if (visible[0] !== portrait || visible[1] === portrait) throw new Error("Incorrect orientation visibility " + visible);
}

async function checkRoundTable() {
  const failure = await evalJs(`(() => {
    const table = document.querySelector(".round-table").getBoundingClientRect();
    const center = document.querySelector(".center-stage").getBoundingClientRect();
    const seats = [...document.querySelectorAll(".round-seat")].map(el => el.getBoundingClientRect());
    if (seats.length !== 8) return "seat count " + seats.length;
    if (Math.abs(center.left + center.right - table.left - table.right) > 2) return "off-center";
    for (const [i, a] of seats.entries()) {
      if (seats.slice(i + 1).some(b => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom))
        return "overlap at seat " + i;
    }
    const root = document.documentElement;
    if (root.scrollHeight > innerHeight || root.scrollWidth > innerWidth) return "page overflow";
    return "";
  })()`);
  if (failure) throw new Error("Round table: " + failure);
}

async function screenshot(name) {
  const r = await cdp("Page.captureScreenshot", { format: "png" });
  const file = path.join(outDir, name);
  fs.writeFileSync(file, Buffer.from(r.data, "base64"));
  console.log("screenshot saved:", file);
}

async function screenshotFullPage(name) {
  const metrics = await cdp("Page.getLayoutMetrics");
  const size = metrics.cssContentSize || metrics.contentSize || { width: 1440, height: 1600 };
  const height = Math.min(3200, Math.max(900, Math.ceil(size.height)));
  const r = await cdp("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: Math.min(1440, Math.ceil(size.width)), height, scale: 1 },
  });
  const file = path.join(outDir, name);
  fs.writeFileSync(file, Buffer.from(r.data, "base64"));
  console.log("fullpage screenshot saved:", file);
}

async function clickByTestId(tid) {
  return await evalJs(`(() => { const b = document.querySelector('[data-testid="${tid}"]'); if (!b || b.disabled) return false; b.click(); return true; })()`);
}

async function clickButtonByText(substr) {
  const ok = await evalJs(`(() => {
    const btns = [...document.querySelectorAll("button")];
    const b = btns.find(x => x.textContent && x.textContent.includes(${JSON.stringify(substr)}) && !x.disabled);
    if (!b) return false;
    b.click();
    return true;
  })()`);
  return ok;
}

async function setReactInput(index, value) {
  await evalJs(`(() => {
    const inputs = [...document.querySelectorAll("input")];
    const el = inputs[${index}];
    if (!el) throw new Error("input not found idx=${index}");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
}

try {
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Page.navigate", { url });

  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  // 等登录框出现
  await waitEval(`document.body.innerText.includes("私人访问口令")`, 15000, "AuthGate rendered");
  await sleep(800);
  await screenshot("login.png");

  await setReactInput(0, "浏览器实测员");
  await setReactInput(1, accessCode);
  await evalJs(`(() => { const b = [...document.querySelectorAll("button")].find(x => x.textContent.includes("入 局") || x.textContent.includes("进入国战大厅")); if (b) b.click(); })()`);

  // 等进入大厅首页
  await waitEval(`document.body.innerText.includes("创建国战房间")`, 15000, "HomeScreen rendered after auth");
  await sleep(300);
  await screenshot("home.png");
  console.log("[browser] Auth + HomeScreen rendered OK");

  // 点击创建房间（通过 data-testid 稳定定位）
  if (!(await clickByTestId("create-room"))) await clickButtonByText("开 设 牌 局");
  await waitEval(`document.body.innerText.includes("座位安排") && (document.body.innerText.includes("开始国战") || document.body.innerText.includes("对局"))`, 15000, "LobbyScreen rendered");
  await screenshot("lobby.png");
  console.log("[browser] Room Lobby rendered OK");

  await viewport(390, 844);
  await waitEval(`document.querySelector('[data-testid="start-game"]')?.getClientRects().length > 0`, 3000, "portrait lobby");

  // 点击开始国战（空位自动补 AI）→ 进入选将
  if (!(await clickByTestId("start-game"))) await clickButtonByText("开始国战");
  await waitEval(`!!document.querySelector(".choose-stage")`, 15000, "choose phase mounted");
  await checkOrientation(true);
  await screenshot("mobile-rotate.png");
  await viewport(1440, 900, false);
  await waitEval(`document.body.innerText.includes("择 将 出 战") && document.querySelectorAll(".hero-cand-card").length === 8`, 15000, "8 candidate cards rendered");
  await sleep(800);
  await screenshot("choose.png");
  console.log("[browser] Choose-General phase rendered 8 candidates OK");
  for (const [w, h] of [[568, 320], [667, 375], [844, 390]]) {
    await viewport(w, h);
    await checkOrientation(false);
    const fits = await evalJs(`[...document.querySelectorAll(".hero-cand-card, .choose-confirm-btn")].every(el => {
      const r = el.getBoundingClientRect();
      return r.width && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    })`);
    await screenshot("mobile-choose-" + w + ".png");
    if (!fits) throw new Error("Candidates outside viewport at " + w);
  }

  // 双势力只能作副将，野心家只能作主将。以出战按钮的实际可用状态确认组合。
  await waitEval(`document.querySelectorAll(".seat-dot.done").length === document.querySelectorAll(".seat-dot").length - 1`, 20000, "bots finished choosing");
  const picked = await evalJs(`(async () => {
    const cards = [...document.querySelectorAll(".hero-cand-card:not(.is-cand-disabled)")];
    const click = async el => { el.click(); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); };
    for (const main of cards) {
      for (const vice of cards) {
        if (main === vice) continue;
        for (const selected of cards.filter(c => c.classList.contains("is-selected"))) await click(selected);
        await click(main);
        if (!main.classList.contains("is-selected")) break;
        await click(vice);
        if (document.querySelector('[data-testid="confirm-choose"]:enabled')) return true;
      }
    }
    return false;
  })()`);
  if (!picked) throw new Error("No legal general pair available");
  await sleep(300);
  await viewport(390, 844);
  await checkOrientation(true);
  await viewport(844, 390);
  await checkOrientation(false);
  await waitEval('document.querySelectorAll(".hero-cand-card.is-selected").length === 2', 2000, "selection persisted");
  await screenshot("mobile-pair.png");
  await viewport(1440, 900, false);
  const confirmed = (await clickByTestId("confirm-choose")) || (await clickButtonByText("确认出战"));
  if (!confirmed) throw new Error("确认出战 button disabled or not found after picking pair");

  // 等正式进入对局牌桌（出现手牌区或战局纪要）
  await waitEval(`document.querySelectorAll(".sgs-card").length > 0 && !!document.querySelector(".arena-table")`, 20000, "Game board entered");
  await sleep(1200);
  // 若轮到自己回合且存在明置按钮，主动明置主将展示高清立绘立牌效果
  await evalJs(`(() => {
    const btns = [...document.querySelectorAll(".gp-reveal-btn")];
    if (btns.length > 0) { btns[0].click(); return true; }
    return false;
  })()`);
  await sleep(1200);
  await viewport(1024, 768, false);
  await checkRoundTable();
  await viewport(1440, 813, false);
  await checkRoundTable();
  await screenshot("board.png");

  const boardSummary = await evalJs(`(() => {
    return {
      textSample: document.body.innerText.slice(0, 350),
      handCards: document.querySelectorAll(".self-dais .sgs-card").length,
      seatCards: document.querySelectorAll(".opp-card").length,
    };
  })()`);
  console.log("[browser] Board summary:", JSON.stringify(boardSummary));

  // 全页长截图（包含所有对手座位、中央舞台和自己手牌）
  await screenshotFullPage("full-board.png");

  // 向下滚动截取自己手牌与操作栏区域
  await evalJs(`window.scrollTo(0, document.body.scrollHeight)`);
  await sleep(400);
  await screenshot("hand.png");
  await evalJs(`window.scrollTo(0, 0)`);

  // 若有自己需要响应的弹窗，先截一张特性图并自动跳过，以便截出干净的手机桌面全景
  const hadPending = await evalJs(`!!document.querySelector(".modal-backdrop")`);
  if (hadPending) {
    await screenshot("pre-reveal-prompt.png");
    await clickButtonByText("不出闪") || await clickButtonByText("跳过") || await clickButtonByText("不救援") || await clickButtonByText("不打出");
    await sleep(600);
  }

  await viewport(390, 844);
  await checkOrientation(true);
  await screenshot("mobile-rotate-playing.png");
  for (const [w, h] of [[568, 320], [667, 375], [844, 390]]) {
    await viewport(w, h);
    await checkOrientation(false);
    await checkRoundTable();
    const visible = await evalJs(`[".center-stage .stage-action", ".self-dais .sgs-card"].every(s => {
      const r = document.querySelector(s)?.getBoundingClientRect();
      return r && r.width && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
    })`);
    await screenshot("mobile-board-" + w + ".png");
    if (!visible) throw new Error("Action or hand outside viewport at " + w);
    const overflow = await evalJs(`[...document.querySelectorAll(".opp-card")].some(el => {
      const card = el.getBoundingClientRect();
      const info = el.querySelector(".opp-info").getBoundingClientRect();
      return info.top < card.top - 1 || info.bottom > card.bottom + 1;
    })`);
    if (overflow) throw new Error("Seat details outside seat at " + w);
  }
  await viewport(390, 844, false);
  await checkOrientation(false);
  await viewport(1440, 900, false);

  if (runtimeErrors.length > 0) {
    throw new Error("Browser runtime exceptions detected: " + runtimeErrors.join("\n"));
  }
  console.log("[browser] console.error count:", consoleErrors.length);
  if (consoleErrors.length) console.log("[browser] console errors sample:", consoleErrors.slice(0, 5));
  console.log("BROWSER E2E PASS (screenshots in " + outDir + ")");
} catch (e) {
  console.error("[browser] E2E failed:", e.message);
  console.error("[browser] runtimeErrors:", runtimeErrors);
  console.error("[browser] consoleErrors:", consoleErrors.slice(0, 10));
  try { await screenshot("error-state.png"); } catch {}
  throw e;
} finally {
  try { ws.close(); } catch {}
  try { proc.kill("SIGKILL"); } catch {}
  await sleep(300);
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}
