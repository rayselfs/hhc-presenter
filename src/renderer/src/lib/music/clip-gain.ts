export const minClipDb = -70
export const maxClipDb = 6

export function clipAmplitude(db: number): number {
  return Number.isFinite(db) ? 10 ** (Math.min(maxClipDb, Math.max(minClipDb, db)) / 20) : 1
}
