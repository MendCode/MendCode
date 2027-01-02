/** What the terminal has to know about the user before a highlight may say why it is shown (`localHighlights`). */
export type HighlightNeed = "hub" | "bots" | "folders" | "chats"

export type Highlight = {
  id: string
  /** The row of the list: at most 30 characters. */
  title: string
  headline: string
  /** One or two sentences. */
  text: string
  /** Up to six lines drawn as the screen shows them: `exampleLine` in view/whatsnew-page.ts gives them their colors. */
  example: string[]
  command: string
  audience: string
  /** Words of its item in CHANGELOG.md: `read more` opens that whole item. */
  change: string
  /** The most striking first: 1 leads the list. */
  rank: number
  for?: HighlightNeed
  fixed?: boolean
}
