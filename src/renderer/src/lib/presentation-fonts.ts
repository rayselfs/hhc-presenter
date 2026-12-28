const KAI_FONT_FAMILIES = ['標楷體', 'DFKai-SB', 'BiauKaiTC', '標楷體-繁']
const ARIAL_FONT_FAMILIES = ['Arial', 'Liberation Sans', 'Helvetica']

function unquote(family: string): string {
  return family.trim().replace(/^(['"])(.*)\1$/, '$2')
}

export function isKaiPresentationFont(family: string): boolean {
  const normalized = unquote(family).toLowerCase()
  return KAI_FONT_FAMILIES.some((candidate) => candidate.toLowerCase() === normalized)
}

// Keep the original family in the document and expand known aliases only when rendering.
export function resolvePresentationFontFamily(family: string): string {
  const tokens = family
    .match(/(?:[^,"']+|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')+/g)
    ?.map((token) => token.trim())
    .filter(Boolean)
  if (!tokens?.length) return family
  let genericFallback: 'serif' | 'sans-serif' | undefined
  const expanded = tokens.flatMap((token) => {
    const name = unquote(token)
    const candidates = isKaiPresentationFont(name)
      ? KAI_FONT_FAMILIES
      : name.toLowerCase() === 'arial'
        ? ARIAL_FONT_FAMILIES
        : []
    if (!candidates.length) return token
    genericFallback ??= isKaiPresentationFont(name) ? 'serif' : 'sans-serif'
    return [name, ...candidates].map((candidate) => JSON.stringify(candidate))
  })
  if (!genericFallback) return family
  expanded.push(genericFallback)
  return [...new Map(expanded.map((token) => [unquote(token).toLowerCase(), token])).values()].join(
    ', '
  )
}
