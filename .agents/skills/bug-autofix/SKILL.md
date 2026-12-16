---
name: bug-autofix
description: 处理公司缺陷系统中指派给当前开发者的缺陷。适用于“修复我的缺陷”（fix my bugs）、继续或返修指定缺陷（如“继续处理 BUG-255625”）、查询后台自动修复进度，以及配置、启动或停止本地轮询。轮询会逐条分析缺陷，在专用工作树中修复并提交到本地，再通过 Yach 通知负责人。
---

# 自动修复缺陷

所有工具都从 `~/.frontend-work-flow/` 读取进度，可用 `FRONTEND_WORK_FLOW_HOME` 覆盖此目录。状态保存在磁盘上，不依赖聊天会话。

- `config.json` 记录工号、通知对象、智能体优先级和产品与仓库的映射 `productId → repositories`。
- `bugs/ledger.json` 记录所有已发现缺陷的状态。除非用户明确要求，否则跳过台账中已处理的缺陷。
- `bugs/BUG-<id>/` 保存单个缺陷的 `bug.json`、`notes.md`、`report.md`、`result.json` 和 `evidence/`。
- `wiki/index.md` 和 `wiki/<repo>.md` 自动汇总缺陷记录和各仓库的运行方式。只编辑 `## 人工备注` 下方的内容，上方会重新生成。
- `worktrees/<repo>/` 是 `autofix/<base>` 分支的专用工作树，每个缺陷单独提交一次。

处理缺陷前，先完整阅读 `~/.frontend-work-flow/runtime/playbook.md`。若文件不存在，运行一次 `npx --yes github:user-name919/frontend-workflow bugfix run-once` 安装运行环境。

## 按请求处理

- **配置轮询**。若 `config.json` 缺少 `workCode`，向用户询问工号并运行 `frontend-work-flow bugfix config --work-code <工号>`。在对应仓库内用 `bugfix add-repo --product <productId>` 逐个绑定产品，再执行 `bugfix start`。
- **立即修复我的缺陷**。运行 `frontend-work-flow bugfix run-once`，拉取缺陷、对照台账去重，再逐个处理。
- **继续处理 BUG-<id>**。按操作手册中的「人工接手」执行。在该缺陷的工作树中操作，向 `notes.md` 追加记录，只有用户同意后才能提交。
- **查看处理结果**。先运行 `frontend-work-flow bugfix status`，再阅读对应的 `report.md`。

禁止推送、合并或修改缺陷系统中的状态。由负责人验证并关闭缺陷。
