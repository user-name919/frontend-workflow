# 第一批　从一个入口识别工作空间

## 接入

在父仓库执行 `frontend-work-flow setup .`。新建需求仍用 `node .ai-dev/scripts/init-change.mjs --title "作业截止时间"`。从子目录调用时需要给出父仓库脚本的实际路径。脚本沿 Git 父子关系找到最近安装了模板的仓库。在子模块单独安装模板会形成独立入口。

只有子模块的场景可以不配文件，脚本递归读取 Git 索引里的子模块，默认每个仓库对应一个项目。业务项目名称、同仓多个应用和依赖关系由父仓库的 `.ai-dev/workspace.json` 声明。例如管理端在父仓库，学生端是子模块。

```json
{
  "schemaVersion": 1,
  "repositories": [
    {"id":"root","path":"."},
    {"id":"web-repo","path":"apps/web"}
  ],
  "projects": [
    {"id":"admin","repositoryId":"root","path":"apps/admin","description":"布置作业"},
    {"id":"web","repositoryId":"web-repo","path":"apps/web","description":"查看并提交作业"}
  ]
}
```

所有路径相对父仓库。若两个应用共用一个 Git 仓库，删除第二条仓库记录，把 `web` 的 `repositoryId` 改为 `root`。若还要开发根目录的工具，可追加路径为 `.` 的项目。路径重叠时选更深的目录。仓库表需覆盖全部子模块，包括嵌套子模块。项目可通过 `dependencies` 列出依赖的项目编号。

## 改动和取舍

[workflowRoot 和 inspectWorkspace](../../template/.ai-dev/scripts/lib/workspace.mjs) 分别查找模板所在仓库、采集工作空间信息。[createFeatureWorkspace](../../template/.ai-dev/scripts/init-change.mjs) 把结果存入 `status.workspace`。原有 `status.project` 保留父仓库信息。普通单仓没有配置时继续使用原结构，历史需求不追填推测出的子仓库基线。

给每个子仓库都安装工作流会拆散同一需求的审批。统一入口可以保留一份需求记录。业务项目由配置显式划分，避免把工具包和样例目录都当成应用。

## 遇到的问题

在没有初始化的子模块目录中，Git 可能会返回父仓库根目录。测试复现了初始化悄悄成功的情况。现在逐个核对真实目录和 Git 返回的根目录，有缺失会在创建需求之前报出路径。先用 `git submodule status --recursive` 检查，按团队流程准备好子仓库再重试。脚本不自动下载、切分支或重置。

父仓库当前提交中的版本 `parentCommit`、已暂存的引用 `indexCommit`、子仓库实际版本 `baseCommit` 可能都不同。保留三者才能分清版本差异是什么时候发生的。分离头指针时 `branch` 为空，已有未提交文件按仓库分别记入 `initialChanges`，基线文件名则使用工作空间相对路径。

## 验证

`node --test test/multi-project.test.mjs test/init-change.test.mjs` 在第一批通过 10 项。新增的两项先复现了子目录找不到模板、未初始化子模块仍能创建需求的问题，再验证修复后能保留本地改动和不同版本。
