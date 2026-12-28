import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  launch: vi.fn(),
  firstWindow: vi.fn(),
  title: vi.fn(),
  onboarding: vi.fn(),
  close: vi.fn(),
  kill: vi.fn()
}))
vi.mock('@playwright/test', () => ({
  _electron: { launch: mocks.launch },
  expect: (value: unknown) => ({
    toHaveTitle: mocks.title,
    toEqual: (expected: unknown) => expect(value).toEqual(expected)
  })
}))
vi.mock('../../../e2e/helpers', () => ({ completeOnboarding: mocks.onboarding }))

import { launchPackaged } from '../../../e2e/helpers/packaged-app'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.firstWindow.mockResolvedValue({})
  mocks.title.mockResolvedValue(undefined)
  mocks.onboarding.mockResolvedValue(undefined)
  const child = Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    signalCode: null,
    kill: mocks.kill
  })
  mocks.close.mockImplementation(async () => {
    child.exitCode = 0
    child.emit('exit')
  })
  mocks.launch.mockResolvedValue({
    firstWindow: mocks.firstWindow,
    close: mocks.close,
    process: () => child
  })
})
afterEach(() => vi.useRealTimers())

describe('packaged app initialization cleanup', () => {
  it('closes a launched process when the first window fails', async () => {
    mocks.firstWindow.mockRejectedValue(new Error('No control window'))
    await expect(launchPackaged('/test/app', '/test/profile')).rejects.toThrow('No control window')
    expect(mocks.close).toHaveBeenCalledOnce()
    expect(mocks.launch).toHaveBeenCalledWith({
      executablePath: '/test/app',
      args: ['--user-data-dir=/test/profile'],
      timeout: 15_000
    })
  })

  it('preserves an onboarding failure after closing the process', async () => {
    mocks.onboarding.mockRejectedValue(new Error('Onboarding failed'))
    await expect(launchPackaged('/test/app', '/test/profile')).rejects.toThrow('Onboarding failed')
    expect(mocks.close).toHaveBeenCalledOnce()
    expect(mocks.kill).not.toHaveBeenCalled()
  })

  it('waits for slow native shutdown without forcing the process to exit', async () => {
    vi.useFakeTimers()
    mocks.title.mockRejectedValue(new Error('Wrong app title'))
    const close = mocks.close.getMockImplementation()!
    mocks.close.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 11_000))
      await close()
    })
    const failure = expect(launchPackaged('/test/app', '/test/profile')).rejects.toThrow(
      'Wrong app title'
    )
    await vi.advanceTimersByTimeAsync(11_000)
    await failure
    expect(mocks.close).toHaveBeenCalledOnce()
    expect(mocks.kill).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
