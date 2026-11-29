// 一次性脚本：生成顶会 Oral 论文列表，如 data/iclr2026-oral.json、data/neurips2025-oral.json
// 名单来自会议官网公开的会议数据（iclr.cc / neurips.cc），摘要和 arXiv 编号来自 arXiv API（按标题匹配），
// arXiv 上找不到的论文，摘要取会议官网的论文页
// 用法：node venue-oral.js iclr 2026 | node venue-oral.js neurips 2025 | node venue-oral.js icml 2026
// （arXiv API 要求每 3 秒最多 1 次请求，两百多篇约 15 分钟；再次运行会复用已有结果，只补缺的）
const fs = require('fs')

const CONF = process.argv[2] || 'iclr'
const YEAR = process.argv[3] || '2026'
const HOST = `https://${CONF}.cc`
const LIST_URL = `${HOST}/static/virtual/data/${CONF}-${YEAR}-orals-posters.json`
const OUT = `data/${CONF}${YEAR}-oral.json`
const VENUE = `${{ iclr: 'ICLR', neurips: 'NeurIPS', icml: 'ICML' }[CONF] || CONF.toUpperCase()} ${YEAR} Oral`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
const clean = (s) => decode(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()

async function get(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'lunran-data (paper list builder)' } })
      if (res.ok) return await res.text()
      if (res.status !== 429 && res.status < 500) throw new Error('HTTP ' + res.status)
    } catch (e) { if (i === tries - 1) throw e }
    await sleep(5000 * (i + 1))
  }
  throw new Error('failed ' + url)
}

async function arxivByTitle(title) {
  const q = title.replace(/[^\w\s-]/g, ' ').replace(/\s+/g, ' ').trim()
  const xml = await get('http://export.arxiv.org/api/query?max_results=3&search_query=' + encodeURIComponent(`ti:"${q}"`))
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1]
    const t = clean((e.match(/<title>([\s\S]*?)<\/title>/) || [])[1])
    if (norm(t) !== norm(title)) continue
    return {
      arxivId: (e.match(/<id>https?:\/\/arxiv\.org\/abs\/([^<]+?)(v\d+)?<\/id>/) || [])[1],
      abstract: clean((e.match(/<summary>([\s\S]*?)<\/summary>/) || [])[1]),
      publishedAt: (e.match(/<published>([^<]+)<\/published>/) || [])[1],
    }
  }
  return null
}

async function abstractFromSite(path) {
  const html = await get(HOST + path)
  return clean((html.match(/class="abstract-content"[^>]*>([\s\S]*?)<\/div>/) || [])[1])
}

;(async () => {
  const { results } = JSON.parse(await get(LIST_URL))
  const seen = new Set()
  // Oral 论文：录用结果写着 Accept (Oral)（ICLR / NeurIPS），或者被安排了 Oral 场次（ICML 2026 的录用结果里不写 Oral）
  // 同一篇 Oral 可能既有 Oral 场次又有 Poster 场次，按标题去重
  const isOral = (x) => /accept \(oral\)/i.test(x.decision || '') || (x.eventtype === 'Oral' && x.decision)
  const orals = results.filter((x) => isOral(x) && !seen.has(norm(x.name)) && seen.add(norm(x.name)))
  // 报告日期：这篇论文在会上的场次时间；个别没有场次时间的用会议开幕日期
  const confStart = orals.map((x) => x.starttime).filter(Boolean).sort()[0]
  const old = fs.existsSync(OUT) ? Object.fromEntries(JSON.parse(fs.readFileSync(OUT, 'utf8')).papers.map((p) => [norm(p.title), p])) : {}
  const papers = []
  for (const [i, x] of orals.entries()) {
    const openreview = x.paper_url || ''
    let p = old[norm(x.name)]
    if (!p || !p.abstract) {
      const ax = await arxivByTitle(x.name).catch(() => null)
      await sleep(3100)
      const abstract = ax?.abstract || (await abstractFromSite(x.virtualsite_url).catch(() => ''))
      p = {
        title: x.name.trim(),
        authors: (x.authors || []).map((a) => a.fullname).slice(0, 8),
        abstract,
        arxivId: ax?.arxivId || '',
        openreview,
        topic: x.topic || '',
      }
    }
    p.site = HOST + x.virtualsite_url // 会议官网论文页：没有 arXiv / OpenReview 链接时作为原文链接
    p.date = x.starttime || confStart
    papers.push(p)
    console.log(`${i + 1}/${orals.length} ${p.arxivId || (p.abstract ? 'iclr-abstract' : 'NO ABSTRACT')}  ${p.title.slice(0, 60)}`)
  }
  fs.mkdirSync('data', { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify({ venue: VENUE, updatedAt: new Date().toISOString(), papers }) + '\n')
  console.log('DONE', papers.length, 'arxiv', papers.filter((p) => p.arxivId).length, 'no abstract', papers.filter((p) => !p.abstract).length)
})()
