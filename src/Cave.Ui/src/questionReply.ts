const openTag = '<send_user_message_question_reply>'
const closeTag = '</send_user_message_question_reply>'

export interface QuestionReply {
  question: string
  answer: string
}

/** Recognizes the full native reply envelope without changing the message used for storage or delivery. */
export function readQuestionReply(text: string): QuestionReply[] | null {
  const source = text.trim()
  if (!source.startsWith(openTag) || !source.endsWith(closeTag)) return null
  try {
    const entries: unknown = JSON.parse(source.slice(openTag.length, -closeTag.length))
    if (!Array.isArray(entries) || entries.length === 0) return null
    const replies: QuestionReply[] = []
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object'
        || typeof entry.questionItemId !== 'string' || !entry.questionItemId
        || typeof entry.question !== 'string' || !entry.question.trim()
        || typeof entry.answer !== 'string') return null
      replies.push({ question: entry.question, answer: entry.answer })
    }
    return replies
  } catch {
    return null
  }
}

/** Keeps exact question replies readable when a prompt supplies a chat title. */
export function questionReplyTitle(text: string): string {
  const first = readQuestionReply(text)?.[0]
  return first ? [first.question, first.answer].filter(Boolean).join(' · ') : text
}
