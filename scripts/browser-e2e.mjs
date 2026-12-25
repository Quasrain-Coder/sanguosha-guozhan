// 无头 Chrome/Edge 真实浏览器 E2E：登录、建房、开局选将、进入牌桌并截图（独立临时用户目录，不触碰日常浏览器）
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.GZ_URL || "https://111.228.13.150:9443/";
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

async function screenshot(name) {
  const r = await cdp("Page.captureScreenshot", { format: "png" });
  const file = path.join(outDir, name);
  fs.writeFileSync(file, Buffer.from(r.data, "base64"));
  console.log("screenshot saved:", file);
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

  // 等登录框出现
  await waitEval(`document.body.innerText.includes("私人访问口令")`, 15000, "AuthGate rendered");
  await sleep(500);
  await screenshot("01-login.png");

  await setReactInput(0, "浏览器实测员");
  await setReactInput(1, accessCode);
  await clickButtonByText("进入国战大厅");

  // 等进入大厅首页
  await waitEval(`document.body.innerText.includes("创建国战房间")`, 15000, "HomeScreen rendered after auth");
  await screenshot("02-home.png");
  console.log("[browser] Auth + HomeScreen rendered OK");

  // 点击创建房间
  await clickButtonByText("创建房间");
  await waitEval(`document.body.innerText.includes("开始国战") && document.body.innerText.includes("座位安排")`, 15000, "LobbyScreen rendered");
  await screenshot("03-lobby.png");
  console.log("[browser] Room Lobby rendered OK");

  // 点击开始国战（空位自动补 AI）→ 进入选将
  await clickButtonByText("开始国战");
  await waitEval(`document.body.innerText.includes("国战选将阶段") && document.querySelectorAll(".cand-card").length === 5`, 15000, "5 candidate cards rendered");
  await sleep(500);
  await screenshot("04-choose-generals.png");
  console.log("[browser] Choose-General phase rendered 5 candidates OK");

  // 智能点选两张同势力候选（根据卡片上 .badge.faction-xxx 的势力标签）
  const picked = await evalJs(`(() => {
    const cards = [...document.querySelectorAll(".cand-card")];
    const info = cards.map((el, idx) => {
      const b = el.querySelector(".badge");
      return { idx, fac: b ? b.textContent.trim() : "" };
    });
    for (let i = 0; i < info.length; i++) {
      for (let j = i + 1; j < info.length; j++) {
        if (info[i].fac === info[j].fac) {
          cards[i].click();
          setTimeout(() => cards[j] && cards[j].click(), 60);
          return { i, j, fac: info[i].fac };
        }
      }
    }
    return null;
  })()`);
  console.log("[browser] clicked same-faction pair:", JSON.stringify(picked));
  await sleep(300);
  const confirmed = await clickButtonByText("确认出战");
  if (!confirmed) throw new Error("确认出战 button disabled or not found after picking pair");

  // 等正式进入对局牌桌（出现手牌区或观战日志，第N回合）
  await waitEval(`document.querySelectorAll(".hand-card").length > 0 || document.body.innerText.includes("战局日志")`, 20000, "Game board entered");
  await sleep(1200);
  await screenshot("05-game-board.png");

  const boardSummary = await evalJs(`(() => {
    return {
      textSample: document.body.innerText.slice(0, 350),
      handCards: document.querySelectorAll(".hand-card").length,
      seatCards: document.querySelectorAll(".seat-card").length,
    };
  })()`);
  console.log("[browser] Board summary:", JSON.stringify(boardSummary));

  // 向下滚动截取自己手牌与操作栏区域
  await evalJs(`window.scrollTo(0, document.body.scrollHeight)`);
  await sleep(400);
  await screenshot("05b-hand-area.png");
  await evalJs(`window.scrollTo(0, 0)`);

  // 若轮到自己出牌，尝试点击一次结束出牌验证交互回路
  const ended = await clickButtonByText("结束出牌");
  if (ended) {
    await sleep(1200);
    await screenshot("06-after-end-turn.png");
    console.log("[browser] Clicked 结束出牌 successfully, game continued");
  }

  if (runtimeErrors.length > 0) {
    throw new Error("Browser runtime exceptions detected: " + runtimeErrors.join("\n"));
  }
  console.log("[browser] console.error count:", consoleErrors.length);
  if (consoleErrors.length) console.log("[browser] console errors sample:", consoleErrors.slice(0, 5));
  console.log("BROWSER E2E PASS (screenshots in " + outDir + ")");
} finally {
  try { ws.close(); } catch {}
  try { proc.kill("SIGKILL"); } catch {}
  await sleep(300);
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}
