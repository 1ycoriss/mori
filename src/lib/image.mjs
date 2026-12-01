import { Jimp } from 'jimp'

/**
 * 长边超过 1024 的图先压到 1024 再送模型。
 *
 * 实测（同一张商品截图）：
 *   1080×2348 → prompt 1031 tokens
 *    471×1024 → prompt  344 tokens（-67%，商品名仍完整识别）
 *    331×720  → prompt  219 tokens（-79%，但商品名只剩 "Chobani"）
 * 所以 1024 是「省 token」和「不丢字」之间的甜点，720 开始拿准确性换钱。
 */
export const MAX_EDGE = 1024
const QUALITY = 85

/**
 * @param {string} filePath
 * @returns {Promise<{ buffer: Buffer, mime: string, resized: boolean, width: number, height: number }>}
 */
export async function prepareForModel(filePath, { maxEdge = MAX_EDGE } = {}) {
  const image = await Jimp.read(filePath)
  const { width, height } = image.bitmap
  const longEdge = Math.max(width, height)

  if (longEdge <= maxEdge) {
    return { buffer: await image.getBuffer('image/jpeg', { quality: QUALITY }), mime: 'image/jpeg', resized: false, width, height }
  }

  const scale = maxEdge / longEdge
  const w = Math.round(width * scale)
  const h = Math.round(height * scale)
  // 只给一个维度，另一个按比例走，避免拉伸变形
  image.resize(width >= height ? { w } : { h })
  const buffer = await image.getBuffer('image/jpeg', { quality: QUALITY })
  return { buffer, mime: 'image/jpeg', resized: true, width: w, height: h }
}
