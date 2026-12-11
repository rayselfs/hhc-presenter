import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)

test('packaging temp cleanup removes only its tracked literal paths', async (t) => {
  const installer = createRequire(require.resolve('electron-winstaller'))
  const temp = installer('temp').track()
  const tempRequire = createRequire(installer.resolve('temp'))
  assert.equal(tempRequire.resolve('rimraf'), require.resolve('./index.cjs'))
  assert.notEqual(require.resolve('rimraf'), tempRequire.resolve('rimraf'))

  const outside = await mkdtemp(join(tmpdir(), 'presenter-cleanup-'))
  t.after(() => rm(outside, { recursive: true, force: true }))
  const marker = join(outside, 'keep')
  await writeFile(marker, 'keep')

  for (const cleanup of [() => temp.cleanup(), () => temp.cleanupSync()]) {
    const tracked = temp.mkdirSync('presenter-[cleanup]')
    await symlink(outside, join(tracked, 'linked-directory'), 'junction')
    const counts = await cleanup()
    assert.equal(counts.dirs, 1)
    await assert.rejects(readFile(tracked), { code: 'ENOENT' })
    assert.equal(await readFile(marker, 'utf8'), 'keep')
  }
})
