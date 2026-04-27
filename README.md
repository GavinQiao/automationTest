# Cursor Automation Sample (Jira -> Cursor -> Git)

目标：提供一个**极简可跑的样板项目**，用于验证“Jira 需求上线/状态变更 → 自动触发 Cursor 云端改代码 → 自动提交 git”的全流程。

当前仓库提供两部分：

- `src/server.ts`: 接收 Jira Webhook 的 HTTP 服务，并把 payload 归一化成 `WorkItem`
- `src/automation.ts`: 自动化入口（目前是 **stub**：根据 issueKey 生成一个 markdown 文件并提交）。你后续把“stub 改代码”那步替换成 Cursor Cloud 的动作即可

经验沉淀文档：

- `docs/CURSOR_AUTOMATION_PLAYBOOK.md`

## 1) 本地启动

```bash
npm install
npm run dev
```

默认端口：`8787`，健康检查：`GET /health`

## 0) 你将要接入的“全自动链路”位置

在这个样板里，链路被拆成三段，方便你把 Cursor Cloud 插入到中间：

- **Jira → Webhook**：`POST /webhooks/jira`
- **Webhook → WorkItem**：`src/jira.ts`（把 Jira payload 归一化）
- **WorkItem → 分支/代码变更/提交**：`src/automation.ts`
  - 当前实现是 stub（写 `generated/<ISSUE>.md`）
  - 你后续把 stub 替换为 “触发 Cursor 云端修改代码并产出 patch/commit” 即可

## 2) 用模拟 payload 走通一遍（不依赖 Jira）

生成一个示例 Jira webhook payload：

PowerShell（注意用 UTF-8 输出，避免出现乱码导致服务端 JSON 解析失败）：

```powershell
node tools/demo-payload.cjs | Out-File -Encoding utf8 -NoNewline payload.json
```

调用 webhook 接口（默认 dry-run，不会提交 git）：

```powershell
Invoke-RestMethod http://localhost:8787/webhooks/jira `
  -Method Post `
  -ContentType "application/json" `
  -InFile payload.json
```

如果要真的创建分支并提交：

- PowerShell：

```powershell
$env:AUTOMATION_DRY_RUN="false"
npm run dev
```

然后再请求一次 webhook。

审计日志：

- `GET /automation/audit`
- 或查看 `.automation/runs.ndjson`

## 2.1) 一键演示（推荐给同事）

会自动：build → 起服务 → 生成 payload → 触发 webhook → 打印 audit + git log → 停服务。

```powershell
npm run demo:e2e
```

## 3) Jira Webhook 配置（Jira Cloud）

在 Jira 管理后台配置 Webhook，指向：

- `POST https://<你的公网域名>/webhooks/jira`

你可以用 ngrok / cloudflared 之类把本地 `8787` 暴露出去。

建议先用“issue updated / issue created”等事件开始；本样板只依赖 payload 中的 `issue.key` 与 `issue.fields.summary`。

## 4) 把 stub 替换为 Cursor 云端自动改代码

在 `src/automation.ts` 的 `applyCodeChangeStub()` 里，目前只是写 `generated/<ISSUE>.md`。

你后续可以替换为：

- 调用 Cursor Automation / Cloud Agent（你们内部的触发方式）
- 让 Cursor 在该分支上按 `workItem.description` 修改代码
- 运行测试/构建
- 成功后继续 `git add/commit`

这个仓库的目的就是把“Jira → 归一化 → 分支/提交”骨架先跑通，方便你把 Cursor 那一步接进去。

## 5) （可选）自动 push + 自动开 PR

支持在成功 commit 后自动 push 并创建 PR（依赖 `gh` 已安装且已登录）。
详见 `docs/CURSOR_AUTOMATION_PLAYBOOK.md` 的第 9 节。

