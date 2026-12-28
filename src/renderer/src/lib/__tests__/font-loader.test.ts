import { vi } from 'vitest'
const font = vi.hoisted(() => {
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  return { pending, finish }
})
vi.mock('@fontsource-variable/noto-sans-tc/index.css', async () => {
  await font.pending
  return {}
})
it('waits for the same CSS load when multiple surfaces request a font concurrently', async () => {
  const { loadLanguageFont } = await import('../font-loader')
  let firstReady = false
  let secondReady = false
  const first = loadLanguageFont('zh-TW').then(() => {
    firstReady = true
  })
  const second = loadLanguageFont('zh-TW').then(() => {
    secondReady = true
  })
  await Promise.resolve()
  expect(firstReady).toBe(false)
  expect(secondReady).toBe(false)
  font.finish()
  await Promise.all([first, second])
  expect(firstReady && secondReady).toBe(true)
})

it('does not block projection when a local-only font alias is unavailable', async () => {
  const fonts = Object.getOwnPropertyDescriptor(document, 'fonts')
  const load = vi.fn().mockRejectedValue(new DOMException('Font unavailable', 'NetworkError'))
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load } })
  try {
    const { loadPresentationFont } = await import('../font-loader')
    await expect(loadPresentationFont('標楷體')).resolves.toBeUndefined()
    await expect(loadPresentationFont('Arial')).resolves.toBeUndefined()
    await expect(loadPresentationFont('Unknown font')).rejects.toMatchObject({
      name: 'NetworkError'
    })
  } finally {
    if (fonts) Object.defineProperty(document, 'fonts', fonts)
    else Reflect.deleteProperty(document, 'fonts')
  }
})
