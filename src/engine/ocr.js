import { createWorker } from 'tesseract.js'
import * as mupdf from 'mupdf'

// Recognise pages and write the result back, invisibly behind the scan or as real text on top of it.
export async function ocr(s, { pages, langs = ['eng'], editable = false, skipText = true, cachePath, dpi = 250 }, progress = () => {}) {
  const list = s.pages(pages).filter(i => !skipText || s.text(i).trim().length < 20)
  if (!list.length) return { pages: 0, words: 0 }
  progress({ text: 'Preparing recognition…', value: 0 })
  let at = 0
  const w = await createWorker(langs, 1, { cachePath, errorHandler: () => {}, logger: m => progress({ text: m.status === 'recognizing text' ? `Page ${at + 1} of ${list.length}` : 'Downloading language data…', value: (at + (m.status === 'recognizing text' ? m.progress : 0)) / list.length }) })
  let count = 0
  try {
    for (; at < list.length; at++) {
      const i = list[at], page = s.page(i), b = page.getBounds(), z = dpi / 72, pix = page.toPixmap(mupdf.Matrix.scale(z, z), mupdf.ColorSpace.DeviceRGB, false)
      const px = pix.getPixels(), st = pix.getStride(), W = pix.getWidth(), H = pix.getHeight()
      const paper = (x, y) => { const o = Math.max(0, Math.min(H - 1, Math.round(y))) * st + Math.max(0, Math.min(W - 1, Math.round(x))) * 3; return [px[o] / 255, px[o + 1] / 255, px[o + 2] / 255] }
      const png = Buffer.from(pix.asPNG()), bgOf = r => paper(r.x0 - 4, r.y0 - 3), words = [], pt = v => v / z
      const { data } = await w.recognize(png, {}, { blocks: true })
      for (const l of (data.blocks || []).flatMap(k => k.paragraphs).flatMap(p => p.lines)) for (const o of l.words) {
        if (o.confidence < 30 || !o.text.trim()) continue
        const q = o.bbox, base = l.baseline && l.baseline.x1 !== l.baseline.x0 ? l.baseline.y0 + (l.baseline.y1 - l.baseline.y0) * (q.x0 - l.baseline.x0) / (l.baseline.x1 - l.baseline.x0) : q.y1
        words.push({ text: o.text, bbox: [b[0] + pt(q.x0), b[1] + pt(q.y0), b[0] + pt(q.x1), b[1] + pt(q.y1)], line: [0, pt(l.bbox.y0), 0, pt(l.bbox.y1)], base: b[1] + pt(base), bg: editable ? bgOf(q) : undefined })
      }
      pix.destroy(); s.applyOcr(i, words, { editable }); count += words.length
    }
  } finally { await w.terminate() }
  return { pages: list.length, words: count }
}
