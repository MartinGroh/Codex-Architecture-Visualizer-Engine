import { cleanup, render, screen } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { afterEach, expect, it } from 'vitest'
import { ChatSearch } from './ChatSearch'

afterEach(cleanup)

it.each([{ ctrlKey: true }, { metaKey: true }])('accepts the Find shortcut on its first visible commit (%o)', (modifier) => {
  const shortcut = new KeyboardEvent('keydown', { key: 'F', shiftKey: true, bubbles: true, cancelable: true, ...modifier })
  function FirstVisibleCommit() {
    useLayoutEffect(() => { document.body.dispatchEvent(shortcut) }, [])
    return null
  }

  render(<><ChatSearch query="" onChange={() => undefined} /><FirstVisibleCommit /></>)
  expect(shortcut.defaultPrevented).toBe(true)
  expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Find chats' }))
})
