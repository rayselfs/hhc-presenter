import { expect, it } from 'vitest'
import { isBulletinScroll } from '@shared/bulletin-projection'
import { followPosition, readPosition } from '../bulletin-text'

function scroller(clientHeight: number, scrollHeight: number): HTMLDivElement {
  const node = document.createElement('div')
  Object.defineProperties(node, {
    clientHeight: { value: clientHeight },
    scrollHeight: { value: scrollHeight }
  })
  return node
}

it('follows the operator through image-only viewports including the bottom edge', () => {
  const operator = scroller(500, 2000)
  operator.append(document.createElement('img'))
  const projection = scroller(800, 3200)
  for (const ratio of [0, 0.5, 1]) {
    operator.scrollTop = ratio * 1500
    const position = readPosition(operator)
    expect(position).toEqual({ scrollRatio: ratio })
    expect(isBulletinScroll({ pageId: 'page', position })).toBe(true)
    followPosition(projection, position!)
    expect(projection.scrollTop).toBe(ratio * 2400)
  }
  expect(isBulletinScroll({ pageId: 'page', position: { scrollRatio: 1.5 } })).toBe(false)
})

it('preserves horizontal position on a zoomed paper page', () => {
  const editor = scroller(400, 800)
  const projection = scroller(600, 1200)
  Object.defineProperty(editor, 'scrollWidth', { value: 200 })
  Object.defineProperty(projection, 'scrollWidth', { value: 600 })
  editor.scrollLeft = 100
  editor.scrollTop = 400
  const position = readPosition(editor)!
  expect(isBulletinScroll({ pageId: 'page', position })).toBe(true)
  expect(isBulletinScroll({ pageId: 'page', position: { ...position, horizontalRatio: 2 } })).toBe(
    false
  )
  followPosition(projection, position)
  expect(projection.scrollLeft).toBe(300)
  expect(projection.scrollTop).toBe(600)
})
