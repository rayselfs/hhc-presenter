import { describe, expect, it } from 'vitest'
import { resolvePresentationFontFamily } from '../presentation-fonts'

describe('presentation font rendering aliases', () => {
  it('preserves the preferred Kai family with equivalent Windows and Mac fallbacks', () => {
    expect(resolvePresentationFontFamily('標楷體')).toBe(
      '"標楷體", "DFKai-SB", "BiauKaiTC", "標楷體-繁", serif'
    )
    expect(resolvePresentationFontFamily('BiauKaiTC')).toBe(
      '"BiauKaiTC", "標楷體", "DFKai-SB", "標楷體-繁", serif'
    )
    expect(resolvePresentationFontFamily('DFKai-SB')).toBe(
      '"DFKai-SB", "標楷體", "BiauKaiTC", "標楷體-繁", serif'
    )
  })

  it('expands existing font stacks without disturbing unrelated families or repeated aliases', () => {
    expect(resolvePresentationFontFamily('"Arial", "Family, Example", "DFKai-SB"')).toBe(
      '"Arial", "Liberation Sans", "Helvetica", "Family, Example", "DFKai-SB", "標楷體", "BiauKaiTC", "標楷體-繁", sans-serif'
    )
    expect(resolvePresentationFontFamily('"Arial", "Liberation Sans", sans-serif')).toBe(
      '"Arial", "Liberation Sans", "Helvetica", sans-serif'
    )
    expect(resolvePresentationFontFamily('Noto Sans TC Variable')).toBe('Noto Sans TC Variable')
    expect(resolvePresentationFontFamily('serif')).toBe('serif')
  })
})
