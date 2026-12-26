import { describe, expect, it, vi, type Mock } from 'vitest'
import { measurePdfPages } from '../pdf-render'

function makePage(width: number, height: number): { getViewport: Mock } {
  return {
    getViewport: vi.fn(({ scale }: { scale: number }) => ({
      width: width * scale,
      height: height * scale
    }))
  }
}

describe('PDF rendering limits', () => {
  it('keeps normal page scale and bounds poster and panorama canvases proportionally', async () => {
    const page = makePage(640, 360)
    const getPage = vi
      .fn()
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce(makePage(7680, 4320))
      .mockResolvedValueOnce(makePage(16384, 512))
    const sizes = await measurePdfPages(3, getPage, 2, () => true)
    expect(sizes).toEqual([
      { width: 1280, height: 720 },
      { width: 3840, height: 2160 },
      { width: 8192, height: 256 }
    ])
    expect(page.getViewport).toHaveBeenCalledOnce()
  })

  it('yields before measuring, limits pending pages and stops after document replacement', async () => {
    const getPage = vi.fn().mockResolvedValue(makePage(640, 360))
    let current = true
    getPage.mockImplementationOnce(async () => {
      await Promise.resolve()
      current = false
      return makePage(640, 360)
    })
    const sizes = measurePdfPages(1000, getPage, 2, () => current)
    expect(getPage).not.toHaveBeenCalled()
    await expect(sizes).resolves.toBeUndefined()
    expect(getPage).toHaveBeenCalledTimes(8)
  })
})
