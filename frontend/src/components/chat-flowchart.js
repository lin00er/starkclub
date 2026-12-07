// 只接受有界的节点/连线 JSON，文字全部转义，不执行模型输出的脚本和链接。
export function renderFlowchart(source, escape) {
  const graph = JSON.parse(source)
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges) || !graph.nodes.length || graph.nodes.length > 12 || graph.edges.length > 20) throw new Error('流程图规模超限')
  const nodes = new Map(), edges = graph.edges
  for (const item of graph.nodes) {
    if (typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(item.id) || nodes.has(item.id) || typeof item.label !== 'string' || !item.label.trim() || item.label.length > 80) throw new Error('流程节点无效')
    nodes.set(item.id, { ...item, incoming: 0, level: 0 })
  }
  for (const edge of edges) {
    if (!nodes.has(edge.from) || !nodes.has(edge.to) || (edge.label != null && (typeof edge.label !== 'string' || edge.label.length > 40))) throw new Error('流程连线无效')
    nodes.get(edge.to).incoming++
  }
  const queue = [...nodes.values()].filter(item => !item.incoming), sorted = []
  while (queue.length) {
    const node = queue.shift(); sorted.push(node)
    for (const edge of edges.filter(item => item.from === node.id)) {
      const next = nodes.get(edge.to); next.level = Math.max(next.level, node.level + 1)
      if (--next.incoming === 0) queue.push(next)
    }
  }
  if (sorted.length !== nodes.size) throw new Error('请使用不含循环的流程图')
  const levels = Array.from({ length: Math.max(...sorted.map(item => item.level)) + 1 }, (_, i) => sorted.filter(item => item.level === i))
  const width = Math.max(340, ...levels.map(level => level.length * 200 + 30)), height = levels.length * 140 + 20
  for (const level of levels) level.forEach((node, i) => { node.x = width / (level.length + 1) * (i + 1); node.y = node.level * 140 + 16 })
  const connections = edges.map(edge => {
    const from = nodes.get(edge.from), to = nodes.get(edge.to), begin = from.y + 78, end = to.y - 6, middle = (begin + end) / 2
    return '<g><path d="M ' + from.x + ' ' + begin + ' V ' + middle + ' H ' + to.x + ' V ' + end + '" fill="none" stroke="#8f88b4" stroke-width="2"/>' +
      '<path d="M ' + (to.x - 4) + ' ' + (end - 5) + ' L ' + to.x + ' ' + end + ' L ' + (to.x + 4) + ' ' + (end - 5) + '" fill="none" stroke="#8f88b4" stroke-width="2"/>' +
      (edge.label ? '<text x="' + ((from.x + to.x) / 2 + 8) + '" y="' + (middle - 8) + '" fill="#5c5478" font-size="12">' + escape(edge.label) + '</text>' : '') + '</g>'
  }).join('')
  const boxes = sorted.map(node => {
    const chars = Array.from(node.label), lines = []
    for (let i = 0; i < chars.length; i += 12) lines.push(chars.slice(i, i + 12).join(''))
    const visible = lines.slice(0, 3); if (lines.length > 3) visible[2] = visible[2].slice(0, 10) + '…'
    return '<g><title>' + escape(node.label) + '</title><rect x="' + (node.x - 88) + '" y="' + node.y + '" width="176" height="78" rx="12" fill="#f3f0fc" stroke="#c8bee8"/>' +
      '<text text-anchor="middle" fill="#342c51" font-size="14">' + visible.map((line, index) => '<tspan x="' + node.x + '" y="' + (node.y + 39 - (visible.length - 1) * 9 + index * 18) + '">' + escape(line) + '</tspan>').join('') + '</text></g>'
  }).join('')
  return '<figure class="chat-flowchart"><figcaption>事务流程</figcaption><div class="flowchart-scroll"><svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="事务流程图" viewBox="0 0 ' + width + ' ' + height + '" style="min-width:' + Math.min(width, 700) + 'px">' + connections + boxes + '</svg></div><details><summary>查看文字步骤</summary><ol>' + sorted.map(node => '<li>' + escape(node.label) + '</li>').join('') + '</ol></details></figure>'
}
