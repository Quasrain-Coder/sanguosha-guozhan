import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startGameServer, RunningGameServer } from "../index";
import type { RoomView, ServerMessage } from "../../shared/types";
import { createGame, dispatch } from "../../engine/runner";
import { defaultPacksFor } from "../../shared/packs";

function assertNoCrossPlayerOverlap(candsMap: Record<number, string[]> | string[][]) {
  const arr = Array.isArray(candsMap) ? candsMap : Object.values(candsMap);
  const seen = new Set<string>();
  for (const list of arr) {
    expect(new Set(list).size).toBe(list.length); // 单份内部无重复
    for (const id of list) {
      expect(seen.has(id)).toBe(false); // 任意两份之间无重复
      seen.add(id);
    }
  }
}

describe("真人对战选将严格零重叠与防重复出战", () => {
  it("三规则包任意人数开局，所有玩家候选两两之间零重叠且各有合法对", () => {
    for (const ruleset of ["gz2027", "v2", "classic"] as const) {
      for (const n of [2, 4, 6, 8]) {
        for (let s = 1; s <= 15; s++) {
          const st = createGame(Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isBot: false })), { seed: 8800 + s, ruleset });
          assertNoCrossPlayerOverlap(st.candidates);
          for (let seat = 0; seat < n; seat++) {
            const c = st.candidates[seat];
            let hasPair = false;
            for (const a of c) for (const b of c) if (a !== b) {
              const ga = (st as any) && requireGen(a), gb = requireGen(b);
              if (ga && gb && (ruleset !== "gz2027" ? ga.faction === gb.faction : true)) {
                if (ruleset !== "gz2027") { if (ga.faction === gb.faction) hasPair = true; }
              }
            }
            if (ruleset === "gz2027") {
              const { validatePair2027 } = requireGz();
              for (const a of c) for (const b of c) if (a !== b && validatePair2027(a, b).ok) hasPair = true;
            }
            expect(hasPair).toBe(true);
          }
        }
      }
    }
  });

  it("2027 勾选少量分包导致池子不足8×人数时仍严格零重叠，宁可少发也绝不发重", () => {
    // 只勾一个非基础小包 + 基础包，池子仅几十张分给8人
    const st = createGame(Array.from({ length: 8 }, (_, i) => ({ name: `P${i}`, isBot: false })), {
      seed: 4321, ruleset: "gz2027", allowFiveFactions: true, enabledPacks: ["limited"],
    });
    // 引擎层死守“绝不重叠”底线：即使物理牌只有4张分给8人，也绝不发重（前面分到牌的不重复，后面没有就不硬塞）
    assertNoCrossPlayerOverlap(st.candidates);
  });

  it("他人已提交选将后，未提交玩家的剩余候选不会被改动或塞进重叠卡", () => {
    const st = createGame(Array.from({ length: 4 }, (_, i) => ({ name: `P${i}`, isBot: false })), { seed: 777, ruleset: "gz2027" });
    const beforeC1 = st.candidates[1].slice();
    const c0 = st.candidates[0];
    // 找座位0的一对合法对提交
    const { validatePair2027 } = requireGz();
    let m = "", v = "";
    for (const a of c0) for (const b of c0) if (!m && a !== b && validatePair2027(a, b).ok) { m = a; v = b; }
    expect(dispatch(st, 0, { kind: "choose_generals", mainId: m, viceId: v }).ok).toBe(true);
    // 座位1的候选完全不变
    expect(st.candidates[1]).toEqual(beforeC1);
    assertNoCrossPlayerOverlap(st.candidates);
  });

  describe("真实 WebSocket 多真人联机选将防撞车", () => {
    let server: RunningGameServer;
    const CODE = "anti-dup-pass";

    class Cli {
      ws!: WebSocket;
      room: RoomView | null = null;
      token = "";
      lastError = "";
      constructor(public nick: string) {}
      connect(port: number): Promise<void> {
        return new Promise((resolve, reject) => {
          this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
          this.ws.on("open", () => resolve());
          this.ws.on("error", reject);
          this.ws.on("message", raw => {
            const m = JSON.parse(raw.toString()) as ServerMessage;
            if (m.type === "room_state") this.room = m.room;
            if (m.type === "auth_ok") this.token = m.token;
            if (m.type === "error") this.lastError = m.message;
          });
        });
      }
      send(m: object) { this.ws.send(JSON.stringify(m)); }
      async waitFor(fn: () => boolean, ms = 6000) {
        const t0 = Date.now();
        while (!fn()) {
          if (Date.now() - t0 > ms) throw new Error(`timeout ${this.nick} err=${this.lastError} status=${this.room?.status}`);
          await new Promise(r => setTimeout(r, 15));
        }
      }
      close() { try { this.ws.terminate(); } catch {} }
    }

    beforeAll(async () => {
      server = await startGameServer({ host: "127.0.0.1", port: 0, accessCode: CODE, botDelayMs: 10, publicDir: process.cwd() });
    });
    afterAll(async () => {
      if (server) await server.close();
    });

    it("两名真人同时收到完全不重叠的候选，各自提交后全场主副将绝无重复", async () => {
      const A = new Cli("真人甲"), B = new Cli("真人乙");
      try {
        await A.connect(server.port); await B.connect(server.port);
        A.send({ type: "auth", accessCode: CODE, nickname: A.nick });
        B.send({ type: "auth", accessCode: CODE, nickname: B.nick });
        await A.waitFor(() => !!A.token); await B.waitFor(() => !!B.token);
        A.send({ type: "create_room", playerCount: 4, ruleset: "gz2027", allowFiveFactions: true });
        await A.waitFor(() => !!A.room);
        const roomId = A.room!.roomId;
        B.send({ type: "join_room", roomId });
        await B.waitFor(() => B.room?.roomId === roomId);
        A.send({ type: "start_game" });
        await A.waitFor(() => A.room?.status === "playing" && A.room?.game?.phase === "choose");
        await B.waitFor(() => B.room?.status === "playing" && B.room?.game?.phase === "choose");

        const cA = A.room!.game!.candidates || [];
        const cB = B.room!.game!.candidates || [];
        expect(cA.length).toBe(8);
        expect(cB.length).toBe(8);
        // 两个真人客户端各自看到的候选交集必须为 0
        expect(cA.filter(x => cB.includes(x)).length).toBe(0);
        // 且只能看到自己候选里的 chosenGeneralIds（初始为空）
        expect(A.room!.game!.chosenGeneralIds || []).toEqual([]);

        // A 先选，B 在 A 提交瞬间同时提交 B 自己的合法对
        const { validatePair2027 } = requireGz();
        const findPair = (cs: string[]) => {
          for (const a of cs) for (const b of cs) if (a !== b && validatePair2027(a, b).ok) return [a, b];
          return null;
        };
        const pA = findPair(cA)!, pB = findPair(cB)!;
        expect(pA).toBeTruthy(); expect(pB).toBeTruthy();
        A.send({ type: "game_cmd", cmd: { kind: "choose_generals", mainId: pA[0], viceId: pA[1] } });
        B.send({ type: "game_cmd", cmd: { kind: "choose_generals", mainId: pB[0], viceId: pB[1] } });

        await A.waitFor(() => (A.room!.game!.chooseReadySeats || []).length >= 2);
        await B.waitFor(() => (B.room!.game!.chooseReadySeats || []).length >= 2);
        await A.waitFor(() => A.room!.game!.phase === "playing");
        await B.waitFor(() => B.room!.game!.phase === "playing");

        // 本人能看到自己的双将且与各自提交的一致（不重叠）；对手的暗将按防偷看设计为 null
        const meA = A.room!.game!.players.find(p => p.seat === A.room!.mySeat)!;
        const meB = B.room!.game!.players.find(p => p.seat === B.room!.mySeat)!;
        expect([meA.mainGeneral?.id, meA.viceGeneral?.id].sort()).toEqual(pA.slice().sort());
        expect([meB.mainGeneral?.id, meB.viceGeneral?.id].sort()).toEqual(pB.slice().sort());
        expect(pA.some(x => pB.includes(x))).toBe(false);
      } finally {
        A.close(); B.close();
      }
    });

    it("经典40将8人局：40张物理武将池均分为每人5张互不重叠候选，真人绝不与人撞将且正常开局", async () => {
      const A = new Cli("经典房主");
      try {
        await A.connect(server.port);
        A.send({ type: "auth", accessCode: CODE, nickname: A.nick });
        await A.waitFor(() => !!A.token);
        A.send({ type: "create_room", playerCount: 8, ruleset: "classic" });
        await A.waitFor(() => !!A.room && A.room.playerCount === 8);
        A.send({ type: "start_game" });
        await A.waitFor(() => A.room?.status === "playing" && A.room?.game?.phase === "choose");
        const cA = A.room!.game!.candidates || [];
        expect(cA.length).toBe(5); // 40张分给8人严格不重叠 -> 每人5张
        expect(new Set(cA).size).toBe(5);
        // 选一个合法同势力对
        const pair = (() => {
          const byF: Record<string, string[]> = {};
          for (const id of cA) { const f = requireGen(id)?.faction || ""; (byF[f] = byF[f] || []).push(id); }
          for (const k of Object.keys(byF)) if (byF[k].length >= 2) return [byF[k][0], byF[k][1]];
          return null;
        })();
        expect(pair).toBeTruthy();
        A.send({ type: "game_cmd", cmd: { kind: "choose_generals", mainId: pair![0], viceId: pair![1] } });
        // AI 会依次选完剩余座位进入 playing（给足节拍时间）
        await A.waitFor(() => A.room?.game?.phase === "playing", 15000);
        expect(A.room?.game?.phase).toBe("playing");
      } finally {
        A.close();
      }
    });
  });
});

import { GENERALS } from "../../engine/data/generals";
import { validatePair2027 as _vp } from "../../engine/gz2027/choose2027";
function requireGen(id: string) { return GENERALS[id]; }
function requireGz() { return { validatePair2027: _vp }; }
