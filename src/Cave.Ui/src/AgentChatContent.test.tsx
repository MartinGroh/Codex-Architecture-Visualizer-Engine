import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentChatContent, MermaidPreview } from './AgentChatContent'
import { renderAgentChatDiagram } from './agentChatDiagram'

vi.mock('./agentChatDiagram', () => ({ renderAgentChatDiagram: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('AgentChatContent', () => {
  it('reads a browser completion title only from an intact standalone progress directive', () => {
    const text = '::browser-complete{title="Opened and followed CAVE Test"}'
    const artifacts: [] = []
    const url = () => ''
    const { rerender, container } = render(<AgentChatContent text={text} artifacts={artifacts} artifactUrl={url} isProgress />)
    expect(container.textContent).toBe('Opened and followed CAVE Test')
    for (const literal of ['For example: ' + text, '`' + text + '`',
      '::browser-complete{title="Opened" future="keep me"}']) {
      rerender(<AgentChatContent text={literal} artifacts={artifacts} artifactUrl={url} isProgress />)
      expect(container.textContent).toContain('::browser-complete')
    }
    rerender(<AgentChatContent text={text} artifacts={artifacts} artifactUrl={url} isUserPrompt />)
    expect(container.textContent).toContain('::browser-complete')
  })

  it('presents selected and freeform question answers in the bubble and the full reader', () => {
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement) { this.open = true },
      close(this: HTMLDialogElement) { this.open = false },
    })
    const freeform = 'The selected scope applies. '.repeat(28) + 'End of freeform answer.'
    const text = '<send_user_message_question_reply>\n' + JSON.stringify([
      { questionItemId: '["request_user_input_async","call_private",0]', question: 'Which build?', answer: 'Viewer only' },
      { questionItemId: 'private-next', question: 'Anything else?', answer: freeform },
    ]) + '\n</send_user_message_question_reply>'
    const { container } = render(<AgentChatContent text={text} artifacts={[]} artifactUrl={() => ''} isUserPrompt />)
    expect(screen.getByText('Which build?').nextElementSibling?.textContent).toBe('Viewer only')
    expect(screen.getByText('Anything else?').nextElementSibling?.textContent).toContain('The selected scope applies.')
    expect(container.textContent).not.toMatch(/send_user_message|questionItemId|call_private/)

    fireEvent.click(screen.getByRole('button', { name: 'Read full question reply' }))
    const reader = within(screen.getByRole('dialog', { name: /question reply/i }))
    expect(reader.getByText('Anything else?').nextElementSibling?.textContent).toBe(freeform)
    expect(reader.getByText('Which build?').nextElementSibling?.textContent).toBe('Viewer only')
    expect(container.textContent).not.toMatch(/send_user_message|questionItemId|call_private/)
  })

  it('keeps ordinary text and malformed wrappers readable', () => {
    const malformed = '<send_user_message_question_reply>My literal answer</send_user_message_question_reply>'
    const ordinary = 'I pasted this: ' + malformed
    const { rerender, container } = render(<AgentChatContent text={malformed} artifacts={[]} artifactUrl={() => ''} isUserPrompt />)
    expect(container.textContent).toContain('My literal answer')
    expect(container.querySelector('.agent-chat-question-replies')).toBeNull()
    rerender(<AgentChatContent text={ordinary} artifacts={[]} artifactUrl={() => ''} isUserPrompt />)
    expect(container.textContent).toContain('I pasted this:')
    expect(container.textContent).toContain('My literal answer')
  })

  it('uses the artifact endpoint for supported rasters and never loads Markdown images', () => {
    const artifactUrl = vi.fn((id: string) => `/api/chat-artifacts/${id}`)
    render(<AgentChatContent text="**Screenshot** ![Other image](https://example.invalid/unshared.png)" artifacts={[
      { id: 'published', contentType: 'image/png' },
      { id: 'unresolved', contentType: null },
      { id: 'unsupported', contentType: 'image/svg+xml' },
    ]} artifactUrl={artifactUrl} />)

    expect(screen.getByText('Screenshot').tagName).toBe('STRONG')
    expect(screen.getByText('Image preview unavailable (Other image)')).toBeTruthy()
    expect(screen.getAllByText('Image preview unavailable')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Open shared image 1 preview' }).querySelector('img')?.src)
      .toBe(new URL('/api/chat-artifacts/published', window.location.href).href)
    expect(artifactUrl.mock.calls).toEqual([['published']])
  })

  it('keeps an image without a local artifact URL unavailable', () => {
    render(<AgentChatContent text="" artifacts={[{ id: 'image', contentType: 'image/webp' }]}
      artifactUrl={() => 'https://example.invalid/image.webp'} />)

    expect(screen.getByText('Image preview unavailable')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /open shared image/i })).toBeNull()
  })

  it('zooms a scoped image from its fitted dimensions, resets it, and returns focus when closed', () => {
    // jsdom provides the element but has no native dialog top layer.
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement) { this.open = true },
      close(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event('close')) },
    })
    render(<AgentChatContent text="" artifacts={[{ id: 'frame', contentType: 'image/png' }]} artifactUrl={() => '/frame'} />)
    const opener = screen.getByRole('button', { name: 'Open shared image preview' })
    const thumbnail = opener.querySelector('img')!
    Object.defineProperties(thumbnail, { naturalWidth: { value: 3000 }, naturalHeight: { value: 1000 } })
    fireEvent.load(thumbnail)
    fireEvent.click(opener)
    const dialog = screen.getByRole('dialog', { name: 'Shared image' })
    const canvas = within(dialog).getByRole('region', { name: 'Preview canvas' })
    Object.defineProperties(canvas, { clientWidth: { value: 400 }, clientHeight: { value: 300 },
      scrollWidth: { value: 400 }, scrollHeight: { value: 300 } })
    const image = within(canvas).getByRole('img', { name: 'Shared image' })
    const fitted = image.style.width
    expect(fitted).toContain('300cqh')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Zoom in' }))
    expect(image.style.width).not.toBe(fitted)
    expect(within(dialog).getByLabelText('Zoom relative to fit').textContent).toBe('1.5×')
    fireEvent.keyDown(canvas, { key: '+' })
    expect(within(dialog).getByLabelText('Zoom relative to fit').textContent).toBe('2×')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fit to view' }))
    expect(image.style.width).toBe(fitted)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close preview' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('uses bounded fenced Mermaid blocks and opens source when a preview fails', async () => {
    const source = 'flowchart LR\n  A --> B'
    vi.mocked(renderAgentChatDiagram).mockResolvedValue(null)
    render(<AgentChatContent text={'```mermaid\n' + source + '\n```\n\n```text\nNon-diagram\n```'}
      artifacts={[]} artifactUrl={() => ''} />)

    expect(await screen.findByText('Diagram preview unavailable')).toBeTruthy()
    expect(renderAgentChatDiagram).toHaveBeenCalledTimes(1)
    expect(renderAgentChatDiagram).toHaveBeenCalledWith(expect.stringMatching(/^cave-diagram-/), source, expect.any(AbortSignal), expect.any(Object))
    expect(screen.getByText('Mermaid source').closest('details')?.open).toBe(true)
    expect(screen.getByText('Non-diagram').tagName).toBe('CODE')
  })

  it('keeps compact preview clicks and keys within the preview and its dialog', async () => {
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement) { this.open = true },
      close(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event('close')) },
    })
    vi.mocked(renderAgentChatDiagram).mockResolvedValue('/diagram.svg')
    const canvasClick = vi.fn()
    const canvasKey = vi.fn()
    render(<div className="agent-chat-content" onClick={canvasClick} onKeyDown={canvasKey}>
      <MermaidPreview source="graph LR; A --> B" compact />
    </div>)

    const opener = await screen.findByRole('button', { name: 'Open mermaid diagram preview' })
    expect(opener.classList.contains('nopan')).toBe(true)
    fireEvent.keyDown(opener, { key: 'Enter' })
    fireEvent.click(opener)
    const dialog = screen.getByRole('dialog', { name: 'Mermaid diagram' })
    fireEvent.keyDown(within(dialog).getByRole('region'), { key: '+' })
    expect(within(dialog).getByLabelText('Zoom relative to fit').textContent).toBe('1.5×')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close preview' }))
    expect(document.activeElement).toBe(opener)
    expect(canvasClick).not.toHaveBeenCalled()
    expect(canvasKey).not.toHaveBeenCalled()
  })
})
