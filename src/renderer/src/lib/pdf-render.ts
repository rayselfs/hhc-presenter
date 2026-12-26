import type { PDFPageProxy } from 'pdfjs-dist'
import { yieldToMain } from './thumbnail-generator'

const MEASUREMENT_BATCH_SIZE = 8

export function getPdfViewport(
  page: PDFPageProxy,
  scale: number
): ReturnType<PDFPageProxy['getViewport']> {
  const viewport = page.getViewport({ scale })
  const { width, height } = viewport
  // Bound both pixel memory and the longest side of unusually wide or tall pages.
  const ratio = Math.min(
    8192 / Math.max(width, height),
    Math.sqrt((3840 * 2160) / (width * height))
  )
  return ratio < 1 ? page.getViewport({ scale: scale * ratio }) : viewport
}

export async function measurePdfPages(
  count: number,
  getPage: (pageNumber: number) => Promise<PDFPageProxy>,
  scale: number,
  isCurrent: () => boolean
): Promise<Array<{ width: number; height: number }> | undefined> {
  const sizes = []
  for (let start = 0; start < count; start += MEASUREMENT_BATCH_SIZE) {
    await yieldToMain()
    if (!isCurrent()) return
    const length = Math.min(MEASUREMENT_BATCH_SIZE, count - start)
    const pages = await Promise.all(Array.from({ length }, (_, i) => getPage(start + i + 1)))
    if (!isCurrent()) return
    for (const page of pages) {
      const { width, height } = getPdfViewport(page, scale)
      sizes.push({ width: Math.ceil(width), height: Math.ceil(height) })
    }
  }
  return sizes
}
