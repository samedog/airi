import type { KaraokeSongAsset } from '@proj-airi/stage-shared/karaoke'
import type { ExecutableTool, JSONSchema7 } from '@xsai/text'

import { tool } from '@xsai/text'
import { description, pipe, safeParse, strictObject, string } from 'valibot'
import { toJsonSchema } from 'xsschema'

import { useKaraokeStore } from '../stores/karaoke'
import { useKaraokePlayerStore } from '../stores/karaoke-player'

export { useKaraokePlayerStore, useKaraokeStore }

/** Treats "any song", "you pick", an empty string and friends as "no title". */
const NO_TITLE = /^\s*(?:any|any\s+song|anything|whatever|random|surprise|something|your\s+choice|you\s+pick|don'?t\s+care|none|no)\s*$/i

export function normaliseSongRequest(song?: string): string | undefined {
  const wanted = (song ?? '').trim()
  if (!wanted || NO_TITLE.test(wanted))
    return undefined
  return wanted
}

/** Picks the song to perform; `null` when the library is empty. */
export function pickSong(songs: KaraokeSongAsset[], requested?: string): KaraokeSongAsset | null {
  if (songs.length === 0)
    return null

  const wanted = normaliseSongRequest(requested)?.toLowerCase()
  if (wanted) {
    return songs.find(song => song.name.toLowerCase().includes(wanted))
      ?? songs.find(song => song.id.toLowerCase().includes(wanted))
      ?? songs[Math.floor(Math.random() * songs.length)]
  }

  return songs[Math.floor(Math.random() * songs.length)]
}

const singSongParameters = strictObject({
  song: pipe(string(), description('Title or part of the title, or "any" to let you choose. Always pass a value; never omit it.')),
})

const stopSongParameters = strictObject({})

async function createKaraokeToolList(): Promise<ExecutableTool[]> {
  return [
    tool({
      name: 'builtIn_singSong',
      description: [
        'Sing a karaoke song that is installed in the app: the character performs it on stage with',
        'the lyrics, the backing track and lip sync. Use this whenever the owner asks you to sing,',
        'or to sing a particular song by name. Do not claim you are singing without calling it.',
        'The song starts after your reply has been spoken, so keep that reply short: it is the',
        'introduction to the song, and anything you say after the song starts is not spoken aloud.',
      ].join(' '),
      inputSchema: await toJsonSchema(singSongParameters) as JSONSchema7,
      strict: true,
      execute: async (rawInput) => {
        const parsed = safeParse(singSongParameters, rawInput)
        if (!parsed.success)
          return 'Pass the song title, or "any" to let me choose.'
        const { song } = parsed.output
        const karaoke = useKaraokeStore()
        const player = useKaraokePlayerStore()

        // Prefer an explicit id: whichever window can list the library resolves the
        // song, and the stage window only has to play it. When this window cannot
        // list either, the stage resolves the request against its own library.
        if (karaoke.songs.length === 0)
          await karaoke.refresh()
        if (karaoke.songs.length === 0)
          karaoke.restoreCachedSongs()
        const wanted = normaliseSongRequest(song)
        const chosen = pickSong(karaoke.songs, wanted)

        // The stage starts the song once the reply has been spoken; `requestSing`
        // carries an id when this window could resolve one, else the query.
        await player.requestSing(wanted, chosen?.id)

        // A short wait, only to let the stage report a failure before the answer
        // is written. The song itself starts after the answer, so it cannot be
        // playing yet.
        await new Promise(resolve => setTimeout(resolve, 600))

        const state = player.activeState
        const title = chosen ? ` "${chosen.name}"` : wanted ? ` "${wanted}"` : ''
        if (state?.error)
          return `The stage could not sing: ${state.error}`
        if (state?.isPlaying)
          return `Now singing${title}.`
        return `I start${title} as soon as I finish talking.`
      },
    }),
    tool({
      name: 'builtIn_stopSong',
      description: 'Stop the karaoke song that is playing, for example when the owner asks you to stop singing.',
      inputSchema: await toJsonSchema(stopSongParameters) as JSONSchema7,
      strict: true,
      execute: async () => {
        const player = useKaraokePlayerStore()
        if (!player.isPlaying)
          return 'Nothing is playing.'
        player.requestStop()
        return 'Stopped the song.'
      },
    }),
  ]
}
/**
 * The karaoke tools, or none when no karaoke store can be reached.
 *
 * The chat and the stage are often different windows: `requestPlay` posts
 * `{ type: 'play', songId }` over `airi-karaoke-playback-command` when this
 * renderer is not the stage host, so the tools must exist wherever the chat
 * runs. Only a missing Pinia (unit tests, headless callers) hides them.
 */
/**
 * The singer tools, created for one chat request.
 *
 * `stores/chat.ts` adds them unconditionally, next to the wake-word tool: a
 * registration in the synced tool store does not reach the request, and the
 * singer has to work without the owner selecting it first. Without a karaoke
 * store (unit tests, headless callers) they resolve to nothing instead of
 * breaking the request.
 */
export async function createKaraokeTools() {
  try {
    useKaraokeStore()
    useKaraokePlayerStore()
  }
  catch {
    return []
  }
  return createKaraokeToolList()
}
