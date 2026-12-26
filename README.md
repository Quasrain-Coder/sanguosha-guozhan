# 三国杀 · 国战（个人自研版）— Sanguosha Guozhan

一款**纯原创代码**、支持好友在线联机的「三国杀 · 国战」网页游戏。

- **自研服务器权威规则引擎**（TypeScript 严格模式，无第三方桌游引擎依赖、不基于无名杀 GPL 代码）。
- **原创国风立绘美术**：40 位武将立绘、龙纹玉璧卡背、紫檀案几桌面均由本地大模型（Qwen-Image 2.1）生成并压缩为 WebP（全套约 1.7 MB，手机秒开）。
- **真正的服务端房间联机**：房主关闭浏览器也不会解散对局；支持房间号、邀请链接直达、AI 补位、旁观模式、掉线自动重连回原座位、超时/断线自动托管。

> ⚠️ **非官方同人/个人娱乐与学习项目声明**：本项目与游卡网络及任何官方机构无任何关联。「三国杀」及相关名称、商标与游戏规则归原权利人所有。本仓库代码为独立原创实现（MIT 许可证），配图均为 AI 生成的原创插画，未使用任何官方卡面原画或语音素材。请勿用于商业用途。

---

## 游戏截图

| 登录页 | 选将界面 |
|---|---|
| ![登录](docs/screenshots/login.png) | ![选将](docs/screenshots/choose.png) |

| 桌面牌桌全景 | 手机端手牌与技能 |
|---|---|
| ![桌面牌桌](docs/screenshots/full-board.png) | ![手机手牌](docs/screenshots/mobile-hand.png) |

---

## 快速开始（本地跑起来只要 1 分钟）

环境要求：**Node.js ≥ 20.19**（推荐 Node 20 / 22），无需任何原生编译依赖（仅 `ws` + `react` 纯 JS 运行时依赖）。

```bash
git clone https://github.com/Quasrain-Coder/sanguosha-guozhan.git
cd sanguosha-guozhan
npm install

# 构建前后端（输出到 dist/public 与 dist/server）
npm run build

# 设置访问口令并启动（口令只通过环境变量或 env 文件传入，不要写进仓库！）
# Windows PowerShell:
$env:ACCESS_CODE="your-private-pass"; $env:PORT="18443"; npm start
# Linux / macOS:
ACCESS_CODE="your-private-pass" PORT=18443 npm start
```

打开浏览器访问 `http://127.0.0.1:18443/`，输入昵称和口令即可创建房间。把链接和口令发给局域网/Tailscale 内的朋友就能联机。

### 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `HOST` | `127.0.0.1` | HTTP/WS 监听地址（生产建议保持回环地址，由反向代理对外） |
| `PORT` | `18443` | 服务监听端口 |
| `ACCESS_CODE` | 空（有安全警告） | 进入大厅的私人访问口令（公网部署务必设置） |
| `WEB_DIST` | `dist/public` | 前端静态文件目录 |
| `BOT_DELAY_MS` | `550` | 机器人每步操作间隔（毫秒），调小可加速对局节奏 |
| `EMPTY_ROOM_TTL_MS` | `300000` | 无人在线房间自动回收时间（毫秒） |

---

## 核心玩法与规则实现

### 联机与信息隔离（安全架构）
- **权威结算**：所有出牌合法性、转化牌、无懈链、判定、濒死救援、铁索传导、击杀奖惩和胜负全部在服务端确定性执行（种子随机数 + 纯 JSON 状态机，天然支持序列化与重放）。
- **严格按人脱敏**：服务端对每个客户端连接单独计算 `projection` 视图。他人的暗将、手牌、选将候选、观星牌序**绝不会下发**到其他客户端（包括观战者），也无法通过浏览器抓包偷看。
- **掉线重连与托管**：本地持久 `token` 自动找回座位；掉线自动 AI 代打、重连立即交还控制权；响应超时自动代答、出牌超时仅托管当前回合。
- **重开续局**：对局结束后房主可一键「再来一局」保留座位回到大厅。

### 国战规则细节
- **选将与双将**：每人 5 名候选选 2 名同势力武将，自定主副将；初始暗置、起手摸 4 张、随机先手。
- **体力与阴阳鱼**：体力上限 = 两将体力之和向下取整；之和为奇数（半勾玉）在双将全明后发放 1 枚「阴阳鱼」标记（出牌阶段摸 1）。
- **首亮与先驱**：全场首名明置者获得「先驱」标记（出牌阶段手牌摸至 4 张并可偷看一名其他角色的一张暗将，结果记入持久「密报」）。
- **珠联璧合**：经典配对（如诸葛亮×黄月英、周瑜×小乔）双将全明后获得标记，可摸 2 张或濒死当【桃】使用。
- **预明置机制**：暗将带有受伤触发技能（奸雄/反馈/刚烈/遗计）时，受伤后可选择「明置并发动」；暗将带有转化响应技能（武圣/龙胆/倾国）时，可在被杀、万箭、南蛮或决斗响应中先明置再转化出牌。
- **击杀奖惩与胜负**：死亡亮出双将。击杀者势力已明时：同势力弃光所有手牌与装备、异势力摸「明置该势力存活人数+1」张牌。所有存活者真实势力一致（至少一方已公开）或仅剩一人时结束。
- **无懈可击与无懈可击·国**：逐目标询问无懈、支持无懈反无懈；【无懈可击·国】在多目标锦囊上可选「对势力使用」，同时排除同势力其他目标。
- **翻面机制**：武将牌翻面的角色在其下个回合翻回正面并跳过整回合。
- **延时锦囊与判定**：乐不思蜀（非红桃跳出牌）、兵粮寸断（非梅花跳摸牌）、闪电（黑桃 2~9 受 3 雷伤否则顺延）、鬼才/鬼道改判、天妒、红颜判定花色转换。

### 当前武将池（40 名经典国战武将，技能按官方国战规则实装）
- **魏（10）**：曹操（奸雄）、司马懿（鬼才/反馈）、夏侯惇（刚烈）、张辽（突袭）、许褚（裸衣）、郭嘉（天妒/遗计）、甄姬（洛神/倾国）、夏侯渊（神速三段）、徐晃（断粮）、典韦（强袭）
- **蜀（10）**：刘备（仁德）、关羽（武圣/方片无距离）、张飞（咆哮）、诸葛亮（观星/空城）、赵云（龙胆）、马超（马术/铁骑）、黄月英（集智/奇才）、黄忠（烈弓）、魏延（狂骨）、庞统（连环/涅槃）
- **吴（10）**：孙权（制衡）、甘宁（奇袭）、大乔（国色/流离）、黄盖（苦肉）、周瑜（英姿/反间）、陆逊（谦逊/度势）、孙尚香（结姻/枭姬）、孙坚（英魂）、小乔（天香/红颜）、吕蒙（克己/谋断）
- **群（10）**：华佗（除疠/急救）、吕布（无双）、貂蝉（离间/闭月）、袁绍（乱击·国战异花色与同势力补牌版）、贾诩（帷幕/完杀/乱武）、庞德（马术/猛进）、张角（雷击/鬼道）、蔡文姬（悲歌·含翻面）、马腾（马术/雄异）、孔融（名士）

---

## 开发与测试

```bash
npm run typecheck      # 严格 TypeScript 类型检查
npm test               # Vitest：25 项测试（规则单测 + 预明置/新技能专项 + 200 局 AI 模拟 + 真实 WebSocket 多客户端 e2e）
npm run build          # typecheck + Vite 构建前端 + tsc 编译服务端到 dist/server

# 大批量 AI 压测（默认跑 50 局，可传 1000 跑千局模拟）
npx vite-node scripts/sim-check.ts 1000

# 编译产物真实进程冒烟测试
node scripts/smoke-dist.mjs

# 可选：无头 Chrome 全流程 UI 测试与截图（需本机安装 Chrome 或设置 CHROME_BIN）
# 先在另一个终端启动服务并设置 ACCESS_CODE，然后：
GZ_URL=http://127.0.0.1:18443/ ACCESS_CODE=your-pass node scripts/browser-e2e.mjs

# 可选：公网/远程 wss 双客户端整局压测（口令走环境变量）
GZ_WS_URL=wss://example.com/ws ACCESS_CODE=your-pass node scripts/public-wss-e2e.mjs
```

### 目录结构

```
src/
  shared/         共享类型与 WS 协议定义
  engine/         纯 TS 确定性权威规则引擎（prng / helpers / query / cardsFlow / judge / damageFlow / phaseFlow / prompts / ai / projection）
    data/         经典 108 牌堆表、40 武将基础表与技能描述目录
  server/         HTTP 静态托管 + ws 房间服务（rooms.ts / index.ts），含多客户端 e2e 测试
  web/            React 19 + Vite 网页端（暗金国风立绘牌桌、响应式桌面/手机布局）
    public/art/   原创 AI 武将立绘与桌面/卡背（WebP/JPG 静态资源）
tools/art/        立绘批量生成与压缩脚本（仅供美术复现参考，正常构建运行不需要 ComfyUI）
scripts/          压测与端到端验收脚本
```

## 部署到公网服务器（生产参考）

推荐部署形态：`Node 服务监听 127.0.0.1 回环端口` + `Caddy / Nginx 反向代理 HTTPS 和 WSS` + `systemd 常驻`。

### Caddy 反代示例
```
https://your-domain.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:18443 {
        flush_interval -1
    }
}
```
> 若服务器域名未完成 ICP 备案接入且在国内云厂商 80/443 被拦，也可使用已放行的端口配合纯 IP 证书（例如 `https://111.x.x.x:9443`）对外反代。

### systemd 用户服务示例（密钥放 600 权限环境文件）
1. 创建 `~/.config/sanguosha-guozhan/env`（执行 `chmod 600`）：
   ```ini
   HOST=127.0.0.1
   PORT=18443
   WEB_DIST=/opt/sanguosha-guozhan/dist/public
   ACCESS_CODE=change-me-to-a-strong-passphrase
   ```
2. 创建 `~/.config/systemd/user/sanguosha-guozhan.service`：
   ```ini
   [Unit]
   Description=Sanguosha Guozhan server (127.0.0.1:18443)
   After=network.target

   [Service]
   WorkingDirectory=/opt/sanguosha-guozhan
   EnvironmentFile=%h/.config/sanguosha-guozhan/env
   ExecStart=/usr/bin/node dist/server/server/index.js
   Restart=on-failure
   RestartSec=3

   [Install]
   WantedBy=default.target
   ```
3. 启用并启动（确保用户 `Linger=yes` 实现免登录常驻）：
   ```bash
   systemctl --user daemon-reload
   systemctl --user enable --now sanguosha-guozhan
   loginctl enable-linger $USER   # 需要 sudo 权限时执行
   ```

---

## 全扩路线图（Roadmap）

规则包采用模块化设计，逐步向完整国战全扩推进：

- [x] **V1 基础与联机**（已发布）：联机基建、经典 108 牌堆、40 名武将、预明置、断线重连与 AI 托管、原创立绘国风牌桌。
- [ ] **V2 经典四包（阵 / 势 / 权 / 变）**：补齐剩余标准将及四包武将；队列、围攻、阵法技与阵法召唤、主将技/副将技细分、变更副将、鏖战模式。
- [ ] **V3 不臣与君主**：双势力武将、野心家标记通兑与暴露野心/拉拢人心、君主将强制主将及回合开始明置、君主阵亡势力崩塌规则。
- [ ] **V4 九变与紫凤衔佩（晋）**：九变奇珍/场景牌、晋势力武将包、武将版本修订选项。
- [ ] **后续体验增强**：对局快照落盘（重启服务不丢局）、回放与战绩统计、AI 战术深度优化。

欢迎通过 Issue 或 Pull Request 参与规则补全、技能测试用例编写和界面优化！

> **贡献规则提示**：本仓库 `main` 分支已启用 GitHub 分支保护，**不接受直接 push 到 `main`**。所有代码或文档修改都请先切功能/修复分支（`feat/...`、`fix/...`、`chore/...`），推送后通过 Pull Request 合入 `main`。详细协作规范与测试要求见 [AGENTS.md](AGENTS.md)。

## License

代码采用 [MIT License](LICENSE) 开源。
武将插画为 AI 生成的原创美术资源，可随本项目自由使用与二次修改。
本项目为个人娱乐与开源学习作品，非官方产品；请勿将其商业化运营。
