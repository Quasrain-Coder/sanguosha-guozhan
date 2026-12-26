# 仓库协作规范（开发者与 AI Agent 必读）

## 1. 分支与合并铁律（最高优先级）
- **`main` 是受保护的长期主分支，严禁直接 `git commit` 后 `git push` 到 `main`（包括强推 `--force`）。**
- **所有改动（功能、修复、文档、配置）一律在分支上开发，并通过 Pull Request（PR）合入 `main`。**
- 仓库已在 GitHub 服务端开启 `main` 分支保护（强制 PR、禁止直接推送）。即使本地误推，GitHub 也会拒绝。
- 推荐分支命名：
  - `feat/<简短功能名>`：新武将、新规则、新界面功能
  - `fix/<简短问题名>`：规则或界面缺陷修复
  - `chore/<简短事项>`：文档、构建、依赖与测试工具调整
- 提交 PR 的标准流程：
  1. 本地在 `main` 基础上切新分支：`git checkout -b feat/xxx`
  2. 提交代码并通过验证（见下文）后，用中文简明 commit message 提交。
  3. 使用 SSH 推送分支到远端：`git push -u origin feat/xxx`（本仓库 remote 走 `git@github-coder:Quasrain-Coder/sanguosha-guozhan.git` SSH 密钥）。
  4. 在 GitHub 上向 `main` 发起 Pull Request，并在 PR 描述中写清：改动内容、规则依据（如涉及规则修正）、已执行的测试与结果。
  5. PR 合入后删除远端临时分支并同步本地 `main`（`git checkout main && git pull origin main`）。

### 自动合入
- 所有以 `main` 为目标的非草稿 PR（含外部 fork）都参与自动合入，无需贴标签或人工批准合并。尚未准备好的改动请保持 Draft。首次贡献者可能需要维护者先允许 GitHub Actions 运行。
- `PR validation` 在只读环境中对 GitHub 生成的合并结果执行依赖安装、类型检查与构建、全量测试和 1000 局 V2 模拟。未完赛、卡死、崩溃或 AI 拒令都会使检查失败。
- `Auto-merge validated PRs` 只读取 GitHub 元数据，核对检查结果、来源仓库、分支与提交后使用 merge commit 合入。保留分支保护与讨论解决要求。新提交触发新检查，处理冲突后再推送。旧 PR 可以通过添加标签触发检查。
- 管理设置需开启 Allow auto-merge，将 GitHub Actions 的 `Guozhan PR validation` 设为 `main` 必需检查。暂停自动合入时在 Actions 中禁用合并工作流，并取消已排队 PR 的自动合入；保留验证工作流与必需检查。

## 2. 项目架构与修改红线
- **引擎（`src/engine/`）是唯一权威规则结算方**：前端不自行结算伤害、扣牌或判定胜负，只发指令并渲染服务端下发的脱敏 `GameView`。
- **信息隔离铁律**：修改 `projection.ts` 时，绝不允许向他人视图暴露暗置武将、手牌、候选将池、RNG 种子或牌堆顺序。
- **队列顺序铁律**：一个 step 最多弹一次 `setPending`；多步串行结算一律使用一次 `pushNext(state, stepA, stepB, ...)` 按期望执行顺序入队，不要连续分散调用 `pushNext`（后 push 的会被插到队列前面先执行）。
- **状态纯 JSON**：`EngineState` 必须始终可 `JSON.stringify`（不存函数、闭包或共享可变引用）。
- **命名规范**：名字即功能，不使用含糊代号。

## 3. 提交前必跑验证
```bash
npm run typecheck     # 严格 TypeScript 类型检查（必须为 0 错误）
npm test              # 全部 Vitest 测试（规则、预明置/技能专项、200 局模拟信息隔离、WebSocket 多客户端 e2e）
npm run build         # 全量构建前后端到 dist/
```

涉及技能或规则改动时：
- 同步补充 `src/engine/__tests__/` 下的规则单元测试（正常分支 + 边界/无懈/濒死等打断场景）。
- 建议额外跑 `npx vite-node scripts/sim-check.ts 1000` 压测千局 AI 对局，确保零卡死、零兜底。

涉及前端界面改动时：
- 运行 `npm run build`。
- 在本地启动构建产物后用无头 Chrome（`scripts/browser-e2e.mjs`）检查桌面与手机视口布局、手牌可见性与零运行时错误。

## 4. 安全与隐私
- 严禁把访问口令（`ACCESS_CODE`）、API Key、私钥、个人服务器凭据写入仓库任何文件或提交历史中。
- 验收脚本口令一律通过环境变量 `ACCESS_CODE` 传入，默认连接本地回环地址。
- 中文 commit message 或中文文本不要通过 shell 内联重定向写入（避免 UTF-16/乱码），使用 UTF-8 文件或编辑器写入。
