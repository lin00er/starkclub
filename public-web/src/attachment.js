export async function encodeAttachment(file) {
  if (!file?.size) return undefined
  if (file.size > 3 * 1024 * 1024) throw new Error('附件超过 3 MB')
  const base64 = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error('无法读取附件'))
    reader.readAsDataURL(file)
  })
  return { name: file.name, base64 }
}
