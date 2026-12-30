import { describe, expect, it } from "vitest";
import { createGame, advance, dispatch } from "../runner";
import { makeDamageStep, pushNext } from "../flow";
import { isShownGeneralSkill } from "../helpers";
import { enterPlayStep } from "../phaseFlow";
import { botPlayStep } from "../ai";
import { botTryExtendedV2Active } from "../aiExtendedActive";
import { validateActiveSkill as _vas } from "../query";
function awaitImportQuery() { return { validateActiveSkill: _vas }; }

let seq = 700000;
function card(name: string, suit = "spade", rank = 7) {
  return { uid: "cov_" + (seq++), name, suit, rank } as any;
}

function scene(ruleset: "classic" | "v2", ids: string[]) {
  const st: any = createGame(ids.map((_, i) => ({ name: `P${i}`, isBot: false })), { seed: 31, ruleset });
  st.phase = "playing";
  st.turnStep = "play";
  st.turnNumber = 2;
  st.currentTurn = 0;
  st.queue = [];
  st.pending = null;
  st.winner = null;
  st.logs = [];
  for (let i = 0; i < st.players.length; i++) {
    const p = st.players[i];
    p.mainId = ids[i];
    p.viceId = null;
    p.shownMain = true;
    p.shownVice = false;
    p.hp = 3; p.maxHp = 4;
    p.alive = true;
    p.removedMain = false; p.removedVice = false;
    p.hand = [card("sha"), card("shan", "heart", 2)];
    p.grantedSkills = [];
    p.lostSkills = [];
    p.flags = {};
  }
  return st;
}

describe("classic 漏接补齐与 AI 主动技扩展", () => {
  it("classic 蔡文姬【断肠】：被敌方击杀后凶手必须选择失去一张武将牌技能", () => {
    const st = scene("classic", ["caocao", "caiwenji", "guanyu", "lvbu"]);
    // 座位0凶手曹操，座位1蔡文姬，座位2刘备/关羽 势力保持多种
    st.players[0].mainId = "caocao"; st.players[0].viceId = "zhangliao";
    st.players[0].shownMain = true; st.players[0].shownVice = true;
    st.players[1].mainId = "caiwenji";
    st.players[1].hp = 1;
    const sourceSkillsBefore = [st.players[0].mainId, st.players[0].viceId];
    pushNext(st, makeDamageStep({ sourceSeat: 0, targetSeat: 1, amount: 1, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "skill" }));
    let g = 0;
    while (g++ < 80) {
      if (st.pending) {
        if (st.pending.title === "断肠") break;
        // 其它中间弹窗跳过/自动选第一项
        if (st.pending.canPass) dispatch(st, st.pending.playerId, { kind: "pass" }, { autoAdvance: false });
        else dispatch(st, st.pending.playerId, { kind: "answer", option: st.pending.data?.options?.[0]?.value }, { autoAdvance: false });
      }
      advance(st);
    }
    expect(st.pending).toBeTruthy();
    expect(st.pending.title).toBe("断肠");
    const r = dispatch(st, 0, { kind: "answer", option: "0" }, { autoAdvance: false });
    expect(r.ok).toBe(true);
    expect(st.players[0].lostSkills).toContain("jianxiong"); // 主将曹操失去奸雄
  });

  it("classic 孔融【礼让】：弃牌阶段弃牌后可选择交给其他角色", () => {
    const st = scene("classic", ["kongrong", "caocao", "guanyu", "lvbu"]);
    const kr = st.players[0];
    kr.maxHp = 2; kr.hp = 2;
    kr.hand = [card("sha"), card("shan"), card("tao"), card("sha", "club", 9)]; // 4 张手牌超上限 2，需弃 2 张
    enterPlayStep(st, 0);
    dispatch(st, 0, { kind: "end_play" }, { autoAdvance: false });
    let g = 0;
    while (g++ < 30) {
      advance(st);
      if (st.pending && st.pending.tag === "discard_phase") {
        const uids = st.pending.data.allowedCardUids.slice(0, 2);
        dispatch(st, 0, { kind: "answer", cardUids: uids }, { autoAdvance: false });
      } else if (st.pending && st.pending.title === "礼让") {
        break;
      } else if (st.pending) {
        if (st.pending.canPass) dispatch(st, st.pending.playerId, { kind: "pass" }, { autoAdvance: false });
        else break;
      }
      if (st.pending?.title === "礼让") break;
    }
    expect(st.pending).toBeTruthy();
    expect(st.pending.title).toBe("礼让");
    // 选第一张弃牌交给座位1曹操
    const firstU = st.pending.data.allowedCardUids[0];
    dispatch(st, 0, { kind: "answer", cardUids: [firstU] }, { autoAdvance: false });
    if (st.pending && st.pending.title === "礼让·交给谁") {
      dispatch(st, 0, { kind: "answer", targetSeats: [1] }, { autoAdvance: false });
    }
    expect(st.players[1].hand.some((c: any) => c.uid === firstU)).toBe(true);
  });

  it("V2 AI 现在会主动发动直谏、奋迅、尚义等原先不用的主动技且零拒令", () => {
    // 张昭张纮直谏：AI 手里有装备牌、队友有对应空槽
    const st = scene("v2", ["zhangzhaozhanghong", "caocao", "guanyu", "lvbu"]);
    st.players[0].viceId = null;
    st.players[1].mainId = "zhouyu"; // 同为吴势力的友方队友（张昭张纮为吴）
    st.players[1].publicFaction = undefined;
    st.players[1].equip = {};
    st.players[0].hand = [card("qinggang", "spade", 1), card("shan", "heart", 2)];
    st.players[0].hp = 3;
    st.players[0].publicFaction = undefined;
    st.players[0].shownMain = true;
    const { validateActiveSkill: _v } = awaitImportQuery();
    const cmd = botTryExtendedV2Active(st, 0);
    expect(cmd).toBeTruthy();
    if (cmd && cmd.kind === "activate_skill") {
      const r = dispatch(st, 0, cmd, { autoAdvance: false });
      expect(r.ok).toBe(true);
    }

    // 丁奉奋迅：有杀但目标距离远时主动拉近距离
    const st2 = scene("v2", ["dingfeng", "caocao", "guanyu", "lvbu"]);
    // 把座位1放远一点装备+1马拉开距离
    st2.players[1].equip = { horsePlus: card("jueying", "spade", 5) };
    st2.players[0].hand = [card("sha"), card("sha", "club", 8), card("shan")];
    const cmd2 = botTryExtendedV2Active(st2, 0);
    expect(cmd2).toBeTruthy();
    if (cmd2 && cmd2.kind === "activate_skill") {
      const r2 = dispatch(st2, 0, cmd2, { autoAdvance: false });
      expect(r2.ok).toBe(true);
    }
  });
});
