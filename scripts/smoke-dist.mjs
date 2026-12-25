// 对 npm run build 产物做真实进程冒烟测试（启动 dist/server/server/index.js，验证静态托管与 WS 联机）
import { spawn } from "node:child_process";
import WebSocket from "../node_modules/ws/wrapper.mjs";
import assert from "node:assert/strict";

const port = 18499;
const proc = spawn(process.execPath, ["dist/server/server/index.js"], {
  cwd: process.cwd(),
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), ACCESS_CODE: "smoke-pass-123" },
  stdio: ["ignore", "pipe", "pipe"],
});

let outLog = "";
proc.stdout.on("data", d => { outLog += d.toString(); });
proc.stderr.on("data", d => { outLog += d.toString(); });

const sleep = ms => new Promise(r => setTimeout(r, ms));

try {
  // 等服务就绪
  let healthOk = false;
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (r.ok) { healthOk = true; break; }
    } catch {}
    await sleep(100);
  }
  assert(healthOk, "built server did not become healthy");

  const htmlRes = await fetch(`http://127.0.0.1:${port}/`);
  const html = await htmlRes.text();
  assert(html.includes("三国杀"), "index.html should contain title");
  const m = html.match(/src="\.\/(assets\/[^"]+\.js)"/) || html.match(/src="([^"]*assets\/[^"]+\.js)"/);
  assert(m, `index.html should reference hashed asset: ${html}`);
  const assetPath = m[1].replace(/^\.\//, "");
  const jsRes = await fetch(`http://127.0.0.1:${port}/${assetPath}`);
  assert(jsRes.status === 200, "built js asset must return 200");
  const jsText = await jsRes.text();
  assert(jsText.length > 50000, "built js bundle size sanity");

  // WS 连接 + 口令鉴权 + 建房
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  ws.send(JSON.stringify({ type: "auth", accessCode: "smoke-pass-123", nickname: "冒烟测试" }));
  const room = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WS timeout")), 5000);
    ws.on("message", data => {
      const msg = JSON.parse(data.toString());
      if (msg.type === "room_state" && msg.room && msg.room.roomId) {
        clearTimeout(timer);
        resolve(msg.room);
      }
    });
    setTimeout(() => {
      ws.send(JSON.stringify({ type: "create_room", playerCount: 4 }));
    }, 300);
  });
  assert.equal(room.mySeat, 0);
  ws.close();
  console.log("DIST SMOKE OK: http + hashed assets + ws auth + create_room all pass on Node", process.version);
} finally {
  proc.kill("SIGTERM");
  await sleep(200);
  if (!proc.killed) proc.kill("SIGKILL");
  if (outLog) console.log("[server output]\n" + outLog.trim());
}
