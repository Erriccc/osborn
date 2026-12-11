// "Suggest issues" (#575): the user's last turns joined into the text sent for matching (the agent keeps none).
export function recentTalk(messages: { role: string; content: string }[], maxChars = 4000, maxTurns = 20): string {
  const turns = messages.filter((m) => m.role === 'user' && m.content.trim()).slice(-maxTurns).map((m) => m.content.trim())
  let out = ''
  for (let i = turns.length - 1; i >= 0; i--) {
    const next = out ? `${turns[i]}\n${out}` : turns[i]
    if (next.length > maxChars) break
    out = next
  }
  return out || (turns.length ? turns[turns.length - 1].slice(-maxChars) : '')
}
