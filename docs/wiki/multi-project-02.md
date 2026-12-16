# 第二批　分仓记录改动并校验证据

## 复现与定位

在第一批的混合工作空间里，把 `apps/web/item.txt` 从原内容改为 A，删除同仓库的 `remove.txt`，再运行 [recordCodeChanges](../../template/.ai-dev/scripts/record-code-changes.mjs) 生成清单。原实现拿父仓库的提交查询子模块文件，把修改当成新增，删除也丢失了。生成验证快照后再将 A 改成 B，旧快照仍被判定有效。两次父仓库看到的都是子模块有未提交改动。

## 处理方式

1. 传入 `record-code-changes.mjs` 的仍是工作空间相对路径。`ownerOf` 取最长匹配的仓库路径，转换成仓库内路径 `item.txt`。脚本用该仓库建需求时的提交判断文件增删改。原有需求 Wiki 仍归属于父仓库。
2. 进入 `artifacts/coding-changes`，总清单 `changed-files.json` 记录完整路径和仓库编号。各仓库的 `repositories/<id>/changes.patch` 可独立检查，同目录的 `changed-files.json` 记录对应文件。顶层 `changes.patch` 继续供旧入口展示，多仓补丁中可能有重名路径，请勿直接把总补丁应用到父仓库。
3. 子模块记录包含父仓库原始引用、当前暂存引用、实际检出提交。清单单独提示未声明文件，父仓库不再把整个子模块目录当成一条遗漏的业务文件。
4. [computeProjectDigest](../../template/.ai-dev/scripts/lib/snapshots.mjs) 汇总各仓库的当前提交、已跟踪和暂存差异、未跟踪文件以及父仓库暂存的子模块引用。`verifySnapshot` 消费旧证据时重算。仓库目录变化或工作空间配置被改写时需要重新核对范围并建立基线。

## 取舍

只列明参与测试的文件会漏掉间接引用的代码。当前先校验所有已登记仓库，代价是无关仓库的修改也可能触发重新验收。原有单仓需求保留原摘要算法。初始化之前已经存在的本地改动仍用 `preExisting` 标出，同一文件在初始化前后的改动不能自动拆成两份。

## 验证

`node --test test/multi-project.test.mjs test/code-changes.test.mjs test/snapshots.test.mjs` 在第二批通过 13 项。新增的两个用例先复现误判，再确认子模块补丁可以在对应仓库通过 `git apply --reverse --check`，以及 A 改为 B 后旧快照失效。检查不会实际应用补丁。
