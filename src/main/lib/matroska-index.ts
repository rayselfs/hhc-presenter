import { open } from 'node:fs/promises'
import { crc32 } from 'node:zlib'

// Narrow fast path for finite Matroska segments with checksummed SeekHead and Cues.
// Unknown layouts, oversized indexes and malformed elements stay on the repair path.
interface Element {
  id: number
  start: number
  end: number
}

function element(bytes: Buffer, offset: number): Element {
  const idWidth = Math.clz32(bytes[offset]) - 23
  if (idWidth > 4) throw new RangeError()
  const id = bytes.readUIntBE(offset, idWidth)
  offset += idWidth
  const width = Math.clz32(bytes[offset]) - 23
  const start = offset + width
  if (width > 8 || start > bytes.length) throw new RangeError()
  let size = bytes[offset] & (0xff >> width)
  for (let i = offset + 1; i < start; i++) size = size * 256 + bytes[i]
  if (size === 2 ** (width * 7) - 1 || !Number.isSafeInteger(start + size)) throw new RangeError()
  return { id, start, end: start + size }
}

function* children(bytes: Buffer, parent: Element): Generator<Element> {
  if (parent.end > bytes.length) throw new RangeError()
  let offset = parent.start
  while (offset < parent.end) {
    const child = element(bytes, offset)
    if (child.end > parent.end) throw new RangeError()
    yield child
    offset = child.end
  }
}

function checked(bytes: Buffer, parent: Element): Element {
  const crc = element(bytes, parent.start)
  if (
    parent.end > bytes.length ||
    crc.id !== 0xbf ||
    crc.end - crc.start !== 4 ||
    crc.end > parent.end ||
    bytes.readUInt32LE(crc.start) !== crc32(bytes.subarray(crc.end, parent.end))
  )
    throw new RangeError()
  return { ...parent, start: crc.end }
}

function integer(bytes: Buffer, field: Element): number {
  return bytes.readUIntBE(field.start, field.end - field.start)
}

function cuesOffset(head: Buffer, segment: Element): number | undefined {
  const seekHead = element(head, segment.start)
  if (seekHead.id !== 0x114d9b74) return
  for (const seek of children(head, checked(head, seekHead))) {
    if (seek.id !== 0x4dbb) continue
    let target, offset
    for (const field of children(head, seek)) {
      if (field.id === 0x53ab) target = integer(head, field)
      if (field.id === 0x53ac) offset = integer(head, field)
    }
    if (target === 0x1c53bb6b && offset !== undefined && segment.start + offset >= seekHead.end)
      return segment.start + offset
  }
  return undefined
}

export async function hasMatroskaIndex(path: string): Promise<boolean> {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    const read = async (at: number, limit: number): Promise<Buffer> => {
      const bytes = Buffer.alloc(Math.min(size - at, limit))
      const result = await file.read(bytes, 0, bytes.length, at)
      return bytes.subarray(0, result.bytesRead)
    }
    const head = await read(0, 64 * 1024)
    const header = element(head, 0)
    if (header.id !== 0x1a45dfa3) return false
    const type = Array.from(children(head, header)).find((field) => field.id === 0x4282)
    if (!type || head.toString('utf8', type.start, type.end) !== 'matroska') return false
    const segment = element(head, header.end)
    if (segment.id !== 0x18538067 || segment.end !== size) return false
    const offset = cuesOffset(head, segment)
    if (!offset || offset >= size) return false
    const index = await read(offset, 1024 * 1024)
    const cues = element(index, 0)
    if (cues.id !== 0x1c53bb6b) return false
    let first, last
    for (const point of children(index, checked(index, cues))) {
      if (point.id !== 0xbb) return false
      let position
      for (const part of children(index, point)) {
        if (part.id !== 0xb7) continue
        for (const field of children(index, part)) {
          if (field.id === 0xf1) position = segment.start + integer(index, field)
        }
      }
      if (position === undefined || position >= offset || (last !== undefined && position < last))
        return false
      first ??= position
      last = position
    }
    if (first === undefined || last === undefined) return false
    for (const at of new Set([first, last])) {
      const cluster = element(await read(at, 12), 0)
      if (cluster.id !== 0x1f43b675 || at + cluster.end > offset) return false
    }
    return true
  } catch (error) {
    if (error instanceof RangeError) return false
    throw error
  } finally {
    await file.close()
  }
}
