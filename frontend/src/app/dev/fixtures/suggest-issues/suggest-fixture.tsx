'use client'

import { SuggestIssues, type AttentionCards } from '@/components/voice/SuggestIssues'

const cards: AttentionCards = {
  ok: true,
  author: [{ repo: 'acme/rust-parser', number: 42, title: 'Handle nested comments', evidence: 'we should really fix how the rust parser treats comments', topic: 'rust parser' }],
  review: [{ repo: 'acme/rust-parser', number: 57, title: 'Speed up tokenizer', evidence: 'someone could look at the tokenizer PR', topic: 'rust parser' }],
  notes: [],
}

export function SuggestFixture() {
  return (
    <main className="min-h-screen bg-gray-950 p-4 pt-80">
      <div className="flex justify-end"><SuggestIssues onAsk={() => {}} cards={cards} busy={false} defaultOpen /></div>
    </main>
  )
}
