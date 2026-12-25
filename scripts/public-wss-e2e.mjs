// 公网 wss:// 双客户端完整对局端到端验证（不修改服务器配置，纯客户端模拟）
import WebSocket from "../node_modules/ws/wrapper.mjs";

const url = process.env.GZ_WS_URL || "wss://111.228.13.150:9443/ws";
const accessCode = process.env.ACCESS_CODE;
if (!accessCode) throw new Error("ACCESS_CODE env required");

const sleep = ms => new Promise(r => setTimeout(r, ms));

function makeClient(name) {
  return {
    name,
    ws: null,
    room: null,
    token: "",
    lastErr: "",
    connect() {
      return new Promise((resolve, reject) => {
        this.ws = new WebSocket(url, { rejectUnauthorized: true, handshakeTimeout: 10000 });
        this.ws.on("open", resolve);
        this.ws.on("error", reject);
        this.ws.on("message", data => {
          const m = JSON.parse(data.toString());
          if (m.type === "room_state") this.room = m.room;
          if (m.type === "auth_ok") this.token = m.token;
          if (m.type === "error") this.lastErr = m.message;
        });
      });
    },
    send(m) { this.ws.send(JSON.stringify(m)); },
    async waitFor(fn, timeoutMs, label) {
      const t0 = Date.now();
      while (!fn()) {
        if (Date.now() - t0 > timeoutMs) throw new Error(`timeout (${this.name}) waiting ${label}: roomStatus=${this.room?.status} phase=${this.room?.game?.phase} pending=${this.room?.game?.pending?.tag}`);
        await sleep(200);
      }
    },
  };
}

function pickPair(cands) {
  // 从通用卡面名称分组：直接通过拉到的武将 ID 前缀不好判势力，改从页面共享数据不便——用本地读取 generalBase 即可（mjs 读 JSON）
  throw new Error("unused");
}

import fs from "node:fs";
const baseSrc = fs.readFileSync("src/engine/data/generalBase.ts", "utf8");
const factionMap = {};
for (const m of baseSrc.matchAll(/\{ id: "([^"]+)", name: "([^"]+)", sex: "([^"]+)", faction: "([^"]+)"/g)) {
  factionMap[m[1]] = m[4];
}
function pairOf(cands) {
  const byF = {};
  for (const id of cands) {
    const f = factionMap[id] || "qun";
    (byF[f] || (byF[f] = [])).push(id);
  }
  for (const arr of Object.values(byF)) if (arr.length >= 2) return [arr[0], arr[1]];
  throw new Error("no same-faction pair in candidates");
}

const A = makeClient("公网验证A");
const B = makeClient("公网验证B");
const t0 = Date.now();
try {
  await A.connect();
  await B.connect();
  console.log("[public-wss] both clients connected over wss:// with valid TLS verification");

  A.send({ type: "auth", accessCode: "wrong-code-test", nickname: "x" });
  await A.waitFor(() => A.lastErr.includes("口令"), 5000, "wrong password reject");
  console.log("[public-wss] wrong access code rejected correctly");
  A.ws.close();

  // A 重连正常口令
  const A2 = makeClient("公网验证A");
  await A2.connect();
  A2.send({ type: "auth", accessCode, nickname: "测试员甲" });
  await A2.waitFor(() => !!A2.token, 5000, "auth ok A");

  B.send({ type: "auth", accessCode, nickname: "测试员乙" });
  await B.waitFor(() => !!B.token, 5000, "auth ok B");

  A2.send({ type: "create_room", playerCount: 8 });
  await A2.waitFor(() => A2.room && A2.room.mySeat === 0, 8000, "room created");
  const roomId = A2.room.roomId;
  console.log("[public-wss] room created:", roomId);

  B.send({ type: "join_room", roomId });
  await B.waitFor(() => B.room && B.room.mySeat === 1, 8000, "B joined seat 1");
  console.log("[public-wss] B joined by room code into seat 1");

  A2.send({ type: "start_game" });
  await A2.waitFor(() => A2.room?.status === "playing" && A2.room?.game?.phase === "choose", 10000, "game choose phase");
  const ca = A2.room.game.candidates;
  const cb = B.room.game.candidates;
  if (!ca || ca.length !== 5 || !cb || cb.length !== 5) throw new Error("candidate count wrong");
  const pa = pairOf(ca);
  const pb = pairOf(cb);
  A2.send({ type: "game_cmd", cmd: { kind: "choose_generals", mainId: pa[0], viceId: pa[1] } });
  B.send({ type: "game_cmd", cmd: { kind: "choose_generals", mainId: pb[0], viceId: pb[1] } });

  await A2.waitFor(() => A2.room?.game?.phase === "playing", 15000, "enter playing");
  // 隐私校验：A 看 B（座位1）若暗置则看不到牌与将
  const sampleB = A2.room.game.players[1];
  if (sampleB.mainHidden && sampleB.mainGeneral !== null) throw new Error("PRIVACY LEAK: hidden main general exposed over public wss!");
  if (sampleB.hand.length !== 0) throw new Error("PRIVACY LEAK: opponent hand cards exposed over public wss!");
  console.log("[public-wss] both entered playing phase, hidden general/hand privacy verified over public internet");

  A2.send({ type: "set_autoplay", auto: true });
  B.send({ type: "set_autoplay", auto: true });
  await A2.waitFor(() => A2.room?.status === "over" && A2.room?.game?.phase === "over", 360000, "game over via public wss");
  const win = A2.room.game.winner;
  console.log(`[public-wss] GAME FINISHED OVER PUBLIC WSS! winner=${win.faction} seats=${JSON.stringify(win.seats)} elapsed=${((Date.now() - t0) / 1000).toFixed(1)}s`);
  A2.ws.close();
  B.ws.close();
  console.log("PUBLIC WSS E2E PASS");
} catch (e) {
  console.error("PUBLIC WSS E2E FAIL:", e.message);
  try { A.ws?.close(); } catch {}
  try { B.ws?.close(); } catch {}
  process.exit(1);
}
