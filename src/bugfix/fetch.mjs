// 轮询直接查询缺陷系统，不调用模型，空闲时不会消耗模型用量。
export async function fetchActiveBugs(config, fetchImpl = globalThis.fetch) {
  const items = []
  const seenCursors = new Set()
  let after = null
  for (let page = 0; page < 50; page += 1) {
    const url = new URL(config.api.url)
    url.searchParams.set('assigneeWorkCode', config.workCode)
    url.searchParams.set('status', 'active')
    url.searchParams.set('pageSize', String(config.api.pageSize))
    if (after !== null) url.searchParams.set(config.api.afterParam, String(after))

    const response = await fetchImpl(url, {
      headers: { authorization: config.api.authorization, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(20000)
    })
    if (!response.ok) throw new Error(`Bug API HTTP ${response.status}`)
    const body = await response.json()
    if (body?.code !== 200 || !Array.isArray(body.data?.items)) {
      throw new Error(`Bug API returned code ${body?.code}: ${body?.message || 'unexpected payload'}`)
    }
    items.push(...body.data.items)

    after = body.data.nextAfterId ?? null
    if (after === null || seenCursors.has(after)) break
    seenCursors.add(after)
  }

  const unique = new Map()
  for (const item of items) {
    if (Number.isInteger(item?.id) && typeof item.title === 'string' && item.title.trim()) unique.set(item.id, item)
  }
  return [...unique.values()]
}
