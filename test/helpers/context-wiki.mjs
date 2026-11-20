import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

// 测试使用明确的虚构事实；实际业务内容仍由实现者根据来源填写。
export async function fillContextWiki(featureDir, note = '首轮实现') {
  const status = JSON.parse(await readFile(path.join(featureDir, 'status.json'), 'utf8'))
  const wikiPath = path.join(status.project.root, status.contextWiki.path)
  const text = `# 测试需求\n\n- 需求 ID：${status.id}\n\n## 1. 需求目标\n测试加载与重试。\n\n## 2. 已确认的业务规则\n失败后可手动重试。\n\n## 3. 技术实现\n${note}；对应代码 app.js。\n\n## 4. 重要决策\n使用受控测试数据。\n\n## 5. 待确认问题\n本测试范围内无待确认问题。\n\n## 6. 信息依据\n测试需求及当前代码。\n`
  await writeFile(wikiPath, text)
  return { status, wikiPath, text }
}
