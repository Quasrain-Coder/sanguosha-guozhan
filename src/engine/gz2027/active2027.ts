// 2027 主动技能入口汇总（加载时注册所有按钮）
import "./activePart1";
import "./activePart2";
import "./activePart3";

export {
  isGz2027ActiveSkill,
  describeGz2027Buttons,
  validateActiveGz2027,
  executeActiveGz2027,
  registerBtn27,
  getBtn27,
  BTN_2027_MAP,
} from "./active2027Base";
export { grantZongheng2027, isZonghengSpecialId } from "./activePart2";
export { useZhaoshuOnSelf2027, zhaoshuOwner } from "./activePart3";
