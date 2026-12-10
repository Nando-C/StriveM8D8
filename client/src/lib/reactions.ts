import type { Reaction } from '@/types/protocol'

/** What a message can be answered with at a touch, and what each is called. (The server takes exactly these: REACTIONS in src/sockets/messages.js.) */
export const REACTIONS: ReadonlyArray<{ emoji: string; name: string }> = [
  { emoji: '👍', name: 'Thumbs up' },
  { emoji: '❤️', name: 'Heart' },
  { emoji: '😂', name: 'Laughing' },
  { emoji: '😮', name: 'Surprised' },
  { emoji: '😢', name: 'Sad' },
  { emoji: '🙏', name: 'Thank you' },
]

/** What an emoji is called; one this page does not know (a newer server's) is its own name. */
export const reactionName = (emoji: string) => REACTIONS.find(reaction => reaction.emoji === emoji)?.name ?? emoji

/** A message's reactions with one person's put in, replaced or (`emoji: null`) taken out. `undefined` when none are left. */
export const withReaction = (
  reactions: Reaction[] | undefined,
  { userId, username, emoji }: { userId: string; username: string; emoji: string | null },
): Reaction[] | undefined => {
  const others = (reactions ?? []).filter(reaction => reaction.userId !== userId)
  const next = emoji === null ? others : [...others, { userId, username, emoji }]
  return next.length === 0 ? undefined : next
}

export interface ReactionCount {
  emoji: string
  count: number
  /** Whether the user's own is among them. */
  own: boolean
  /** Who, in a line: "You, bob". */
  names: string
}

/** Reactions as they are shown under a message: one entry per emoji, in the order each first appeared. */
export const countReactions = (reactions: Reaction[], ownUserId: string | null): ReactionCount[] => {
  const byEmoji = new Map<string, Reaction[]>()
  for (const reaction of reactions) byEmoji.set(reaction.emoji, [...(byEmoji.get(reaction.emoji) ?? []), reaction])
  return [...byEmoji].map(([emoji, given]) => {
    const own = given.some(reaction => reaction.userId === ownUserId)
    const others = given.filter(reaction => reaction.userId !== ownUserId).map(reaction => reaction.username)
    return { emoji, count: given.length, own, names: [...(own ? ['You'] : []), ...others].join(', ') }
  })
}

export const sameReactions = (a: Reaction[] | undefined, b: Reaction[] | undefined) =>
  a === b || JSON.stringify(a ?? []) === JSON.stringify(b ?? [])
