// 批注使用 Unicode 字符位置；浏览器 Range 的 UTF-16 长度不能直接用于 Python 切片。
export function textAnchor(text, prefix, quote) {
  if (!quote.trim() || !text.startsWith(prefix) || text.slice(prefix.length, prefix.length + quote.length) !== quote) return null
  const startOffset = Array.from(prefix).length
  return { startOffset, endOffset: startOffset + Array.from(quote).length, quote }
}

export function annotationSegments(text, comments) {
  const chars = Array.from(text)
  const ranges = comments.filter(item => item.parent_id == null && Number.isInteger(item.start_offset)
    && item.start_offset >= 0 && item.end_offset > item.start_offset && item.end_offset <= chars.length)
  const boundaries = [...new Set([0, chars.length, ...ranges.flatMap(item => [item.start_offset, item.end_offset])])].sort((a, b) => a - b)
  return boundaries.slice(0, -1).map((start, index) => {
    const end = boundaries[index + 1]
    return { text: chars.slice(start, end).join(''), ids: ranges.filter(item => item.start_offset <= start && item.end_offset >= end).map(item => item.id) }
  })
}
