# Cursor Automation 全流程上手手册（Jira → Cursor → Git）

适用人群：第一次上手 Cursor Automation / Cloud Agent 的研发与效能同学。  
目标：把“Jira 需求状态变化”可靠地转成“自动改代码 + 自动提交（可选再提 PR）”。

> 本仓库是一个最小可跑样板：Jira webhook → `WorkItem` → `runAutomation()`  
> 你要做的主要工作，是把 `src/automation.ts` 里的 `applyCodeChangeStub()` 替换成 Cursor 云端改代码步骤。

---

## 1. 总览：端到端链路长什么样

**推荐的可控链路（强烈建议从 dry-run 开始）**

- Jira：issue created / updated / transitioned（比如进入 “Ready for Dev”）
- Webhook：`POST /webhooks/jira`
- 归一化：`src/jira.ts` → `WorkItem`
- 自动化执行：`src/automation.ts` → `runAutomation()`
  - 建分支：`jira/<ISSUE-KEY>`
  - Cursor 云端改代码（你将接入这里）
  - 运行校验（可选：`npm test` / `npm run build`）
  - `git add/commit`（受 `AUTOMATION_DRY_RUN` 控制）
  - 审计落盘：`.automation/runs.ndjson`

**最重要的两条原则**

- **先可观测，再自动提交**：先把 webhook 接通、payload 解析稳定、审计日志可靠，再打开自动 commit。
- **幂等与可回滚**：同一个 issue 的重复触发，要么不会产生额外提交，要么产生可解释的提交序列；失败必须可重试、可回滚。

---

## 2. 本地快速跑通（给新同事的 5 分钟）

### 2.1 启动服务

```bash
npm install
npm run dev
```

健康检查：`GET /health`

### 2.2 用模拟 Jira payload 调通 webhook

PowerShell（UTF-8 输出，避免 BOM/编码导致 JSON 解析失败）：

```powershell
node tools/demo-payload.cjs | Out-File -Encoding utf8 -NoNewline payload.json
Invoke-RestMethod http://localhost:8787/webhooks/jira `
  -Method Post `
  -ContentType "application/json" `
  -InFile payload.json
```

### 2.3 验证审计

- `GET /automation/audit`
- 或查看 `.automation/runs.ndjson`

---

## 3. Jira Webhook 配置（推荐做法）

### 3.1 事件选择建议

建议从**单一、确定性强**的事件开始：

- **Issue transitioned**：当状态进入 “Ready for Dev / Approved / To Do” 时触发

不建议一开始就监听所有更新（issue updated），因为容易引入噪声与重复触发。

### 3.2 Webhook URL

指向你的服务：

- `POST https://<公网域名>/webhooks/jira`

本地调试可用 ngrok / cloudflared 把 `8787` 暴露出去。

### 3.3 安全校验（生产必做）

样板代码里为了简单**没有做 webhook 签名校验**。生产落地建议至少做到其中一种：

- **共享密钥签名**：Jira → webhook header 携带签名，服务端校验（首选）
- **IP allowlist**：仅允许 Atlassian 出站 IP（维护成本较高）
- **网关鉴权**：在 API Gateway 层做鉴权与限流

落地位置：`src/server.ts` 的 `POST /webhooks/jira` 处理前。

#### 3.3.1 本样板默认提供的最小鉴权（推荐开启）

如果你设置了环境变量：

- `AUTOMATION_WEBHOOK_TOKEN=<token>`

那么 webhook 请求必须携带 header：

- `x-automation-token: <token>`

本地联调时可以不设置（即不校验）。

---

### 3.4 幂等/去重（强烈建议）

Jira webhook 可能发生重放/重复投递。样板默认会在服务端做去重：

- 优先使用 header `x-atlassian-webhook-identifier` 作为幂等 key
- 如果没有该 header，则对 raw body 做 `sha256` 作为幂等 key

已处理过的 key 会写到：

- `.automation/seen.json`

---

## 4. 你需要接入 Cursor 云端自动改代码的位置

### 4.1 代码接入点

在 `src/automation.ts`：

- `runAutomation()`：整体编排（建分支、生成变更、提交、审计）
- `runCursorApplyOrStub()`：**可插拔的接入点**
  - 默认走 stub（保证样板开箱即跑）
  - 如果配置了 `CURSOR_APPLY_COMMAND`，则调用外部命令完成“云端改代码”

### 4.2 推荐的 Cursor 云端改代码“契约”

建议把 Cursor 云端执行抽象成一个函数（伪代码）：

```ts
type CursorApplyInput = {
  branchName: string;
  workItem: {
    issueKey: string;
    summary: string;
    description?: string;
  };
};

type CursorApplyOutput = {
  changedFiles: string[];
  summaryForAudit: string;
};
```

它的实现可以是：

- 调用你们已有的 Cursor Automation / Cloud Agent 触发器（HTTP、队列、CI Job…）
- 传入：
  - repo 标识（或运行环境自带）
  - 目标分支 `branchName`
  - 指令（来自 `workItem.summary/description`）
  - 约束（必须跑 `npm run build`、禁止改某些目录等）
- 输出：
  - 变更文件列表（用于审计/日志）
  - 可读的摘要（用于审计/通知）

然后在 `runAutomation()` 里串起来：

- Cursor 成功 → `git add/commit`
- Cursor 失败 → 写审计 + 返回错误（让上游重试）

### 4.3 本样板里如何模拟“Cursor 云端改代码”

你可以先用本仓库自带的 adapter 验证“接入点”：

- 设置环境变量：
  - `CURSOR_APPLY_COMMAND=node`
- automation 会执行：
  - `node tools/cursor-apply.cjs --input-json "<...>"`

`tools/cursor-apply.cjs` 的 stdout 必须是 JSON：

- `{"changedFiles":["..."],"summaryForAudit":"..."}`

---

## 5. Git 提交策略（建议从保守到激进）

### 5.1 分支策略

样板使用：

- 分支名：`jira/<ISSUE-KEY>`

好处：

- 一眼可追溯
- 同一个 issue 的重复触发默认落到同一分支，便于幂等与复查

### 5.2 提交消息规范

样板提交信息：

- `automation: apply <ISSUE-KEY> - <summary>`

建议在生产环境额外写入：

- Jira key
- 触发来源（webhook event）
- Cursor run id / job id（如果有）

### 5.3 幂等与重复触发

你需要明确一种策略（选一种即可）：

- **幂等提交**：如果 Cursor 产出与当前分支一致，则不产生新提交（推荐）
- **允许重复提交**：每次触发都提交，但要保证提交可解释（不推荐作为起点）

样板里 `stageAndCommit()` 会在“无 staged changes”时直接跳过 commit，用于幂等起步。

---

## 6. Dry-run（非常重要）

`AUTOMATION_DRY_RUN=true` 时：

- 仍然会建分支、产生变更（stub 或 Cursor 变更）
- **不会提交**
- 会写审计，方便你先验证链路稳定性与触发频率

建议上线节奏：

- 第 1 周：全程 dry-run + 只写审计 + 通知到 Slack/邮件
- 第 2 周：开启自动 commit，但不自动 PR
- 第 3 周：自动提 PR + 走 code review（可选）
- 稳定后：再考虑自动合并（通常需要更强的 guardrail）

---

## 9. 自动 push + 自动开 PR（演示闭环：commit → PR）

样板支持在成功 commit 后：

- 自动 `git push` 到远端
- 自动创建代码评审单：
  - GitHub：`gh pr create`（PR）
  - GitLab：`glab mr create`（MR）

### 9.1 开关（环境变量）

- `AUTOMATION_PUSH=true`：push 分支（需要远端存在）
- `AUTOMATION_CREATE_PR=true`：创建 GitHub PR（依赖 `gh`）
- `AUTOMATION_CREATE_MR=true`：创建 GitLab MR（依赖 `glab`）
- `AUTOMATION_REMOTE=origin`：默认 `origin`
- `AUTOMATION_BASE_BRANCH=main`：默认 `main`
- `AUTOMATION_PR_DRAFT=true`：默认 draft PR

### 9.2 本地演示前置条件

- 已配置 git remote（例如 `origin` 指向 GitHub 仓库）
- GitHub PR 模式下已登录 GitHub CLI：
  - `gh auth login`
- GitLab MR 模式下已登录 GitLab CLI：
  - `glab auth login`

### 9.3 运行方式（示例）

```powershell
$env:AUTOMATION_DRY_RUN="false"
$env:AUTOMATION_PUSH="true"
$env:AUTOMATION_CREATE_PR="true"
$env:AUTOMATION_BASE_BRANCH="main"
npm run dev
```

触发一次 webhook 后，在 `GET /automation/audit` 的最新记录里会看到：

- `pushed: true`
- GitHub：`prUrl: "https://github.com/<org>/<repo>/pull/<id>"`
- GitLab：`mrUrl: "https://gitlab.com/<group>/<project>/-/merge_requests/<id>"`

---

## 7. 可观测与排障清单（最常见问题）

### 7.1 PowerShell 请求失败 / 乱码 / JSON parse error

现象：

- 服务端提示 JSON 解析失败

原因：

- `payload.json` 可能带 BOM 或编码不是 UTF-8

解决：

- 用手册里的方式生成 payload：
  - `Out-File -Encoding utf8 -NoNewline`

### 7.2 webhook 重放/重复触发

建议：

- 在审计里记录：
  - `issueKey`
  - webhook event / timestamp
  - branchName / commitSha
- 上游（网关/队列）配合做限流与重试退避

### 7.3 Cursor 云端改代码失败

建议把失败分成三类并明确动作：

- **可重试**：网络、临时资源不足 → 自动重试
- **不可重试**：指令不完整、测试失败 → 返回错误 + 通知人工
- **部分成功**：产生变更但未通过校验 → 保留分支，提 PR 或标记需要人工处理

---

## 8. 团队落地 Checklist（复制就能用）

- **Jira**
  - 选定触发事件（建议 transitioned）
  - 明确触发的状态与字段要求（summary/description）
- **Webhook 服务**
  - 鉴权（签名/网关）
  - 限流
  - 审计
- **Cursor 云端**
  - 明确输入契约（issueKey/summary/description）
  - 明确约束（禁止改哪些目录、必须跑哪些命令）
  - 产出可追溯 run id
- **Git/CI**
  - 开启 `AUTOMATION_DRY_RUN` 灰度
  - 建立失败通知与人工兜底流程

