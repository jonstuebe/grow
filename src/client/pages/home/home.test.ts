import { describe, expect, it } from 'vitest'

import { HomeAsyncData, Message, init, update } from '.'

const data = {
  accounts: [],
  summary: { totalBalanceCents: 0, activeAccountCount: 0, archivedAccountCount: 0 },
}

describe('home update', () => {
  it('starts loading and fetches', () => {
    const init_ = init()
    expect(init_.model.data._tag).toBe('Loading')
    expect(init_.commands ?? []).toHaveLength(1)
  })

  it('keeps stale data when a refetch fails', () => {
    const success = update({ data: HomeAsyncData.Loading() }, Message.SucceededFetchHome({ data }))
    expect(success.model.data._tag).toBe('Success')
    const failure = update(success.model, Message.FailedFetchHome({ error: 'offline' }))
    expect(failure.model.data._tag).toBe('Stale')
    const retry = update(failure.model, Message.ClickedRetry())
    expect(retry.model.data._tag).toBe('Loading')
    expect(retry.commands ?? []).toHaveLength(1)
  })

  it('re-fetches on a live change without dropping what is shown', () => {
    const success = update({ data: HomeAsyncData.Loading() }, Message.SucceededFetchHome({ data }))
    const live = update(success.model, Message.ReceivedLiveChange())
    expect(live.model.data._tag).toBe('Success')
    expect(live.commands ?? []).toHaveLength(1)
  })
})
