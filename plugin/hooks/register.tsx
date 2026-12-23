import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Handoff } from '../types'

type Draft = Pick<Handoff, 'text' | 'command' | 'note'>

const PANE = 'handoffs'
const DAY = 86_400_000
const MARKER = /^(?:[-*]|\d+\.)\s+/

// Only redraws the readers: the ledger is read from the store at each draw, because
// a desktop session starts in a spare folder and gets its real cwd afterwards.
const tick = atom({ plugin: 'handoff-ledger', key: 'tick' } as const, 0, { shape: 'tick-1' })
const armed = atom({ plugin: 'handoff-ledger', key: 'armed' } as const, false, { shape: 'armed-1' })

const parse = (answer: string, heading: string): Draft[] => {
  const lines = answer.split('\n')
  const start = lines.map(l => l.trim()).lastIndexOf(heading)
  if (start === -1) return []

  const found: Draft[] = []
  let fence: { indent: number; lines: string[] } | undefined
  let listed = false
  for (const raw of lines.slice(start + 1)) {
    const line = raw.trim()
    if (line.startsWith('```')) {
      if (fence === undefined) {
        fence = { indent: raw.indexOf('`'), lines: [] }
        continue
      }
      const command = fence.lines.join('\n')
      fence = undefined
      const last = found.at(-1)
      if (last !== undefined && last.command === undefined) last.command = command
      else found.push({ text: '', command })
      continue
    }
    if (fence !== undefined) {
      const { indent } = fence
      fence.lines.push(raw.slice(0, indent).trim() === '' ? raw.slice(indent) : line)
      continue
    }
    if (line === '') continue
    const text = line.replace(MARKER, '')
    const marked = text !== line
    listed ||= marked
    const last = found.at(-1)
    if (last !== undefined && last.text === '' && !marked) last.text = text
    // In a bulleted block an unmarked line is the item's why, not a new item.
    else if (listed && !marked && last !== undefined) last.note = last.note === undefined ? text : `${last.note} ${text}`
    else found.push({ text })
  }
  return found
}

const key = async ($: EngineInterface) => `open:${await $.session.cwd()}`

const load = async ($: EngineInterface): Promise<Handoff[]> => {
  const stored = await $.store.get(await key($))
  return Array.isArray(stored) ? (stored as Handoff[]) : []
}

// Each write is the whole list: two interleaved, and one drops the item the other just added.
let queue: Promise<unknown> = Promise.resolve()

const change = ($: EngineInterface, fn: (list: Handoff[]) => Handoff[]) => {
  const work = async () => {
    await $.store.set(await key($), fn(await load($)))
    // A Clear all armed against one list must not fire on another.
    await update($, armed, () => false)
    await update($, tick, n => n + 1)
  }
  queue = queue.then(work, work)
  return queue
}

// Opening an open pane only retitles it: one behind another tab comes forward by being reopened.
const show = async ($: EngineInterface, title: string) => {
  const pane = (await $.ui.panes()).find(p => p.id === PANE)
  if (pane?.isShown === false) await $.ui.close({ id: PANE })
  await $.ui.open({ id: PANE, title })
}

export const register: Register = (on, options) => {
  const heading = (options.heading as string).trim()
  const title = heading.replace(/^[#*_\s]+|[*_\s]+$/g, '')

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'handoffs', description: 'Open the hand-off ledger pane' })
    return next(e)
  })

  on('command.run', { command: 'handoffs' }, async $ => {
    await show($, title)
    return { text: 'Hand-off ledger opened.' }
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    const found = parse(e.answer, heading)
    if (found.length === 0) return r
    const at = await $.clock.now()
    await change($, list => [
      ...list,
      ...found
        // A command is the item's identity: a reply rewords the line beside it.
        .filter((f, i) => ![...list, ...found.slice(0, i)].some(o => o.command === f.command && (f.command !== undefined || o.text === f.text)))
        .map((f, i) => ({ ...f, id: `${at}-${i}`, at })),
    ])
    return r
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    // A background run has only started: its exit is not in this result.
    if (ran.deny !== undefined || ran.isError || ran.result.backgroundTaskId !== undefined) return ran
    const command = e.command.trim()
    const isRun = (o: Handoff) => o.command?.trim() === command
    if ((await load($)).some(isRun)) await change($, list => list.filter(o => !isRun(o)))
    return ran
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const below = await next(e)
    await read($, tick)
    const list = await load($)
    if (e.props.hasSurvey || list.length === 0) return below

    const { Box, Button } = $.ui.resolve(e)
    const button = (
      <Button
        key="handoffs"
        plain
        label={`✋ ${title} ${list.length}`}
        onPress={() => {
          void show($, title)
        }}
      />
    )
    // In a row with core's own drawing, the desktop app draws the button at the right edge.
    if (below.type === 'engine') {
      return (
        <Box flexDirection="column">
          {below}
          <Box>{button}</Box>
        </Box>
      )
    }
    return (
      <Box flexDirection="row" gap={2}>
        {below}
        {button}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Markdown, Button } = $.ui.resolve(e)
    await read($, tick)
    const list = await load($)
    const now = await $.clock.now()
    const isArmed = await read($, armed)

    return (
      <Box flexDirection="column" gap={1}>
        {list.length === 0 && <Text dimColor>Nothing owed.</Text>}
        {list.map(item => {
          const days = Math.floor((now - item.at) / DAY)
          const { command, note } = item
          return (
            <Box flexDirection="column">
              {item.text !== '' && <Markdown text={item.text} />}
              {days >= 1 && <Text dimColor>{days}d ago</Text>}
              {note !== undefined && <Markdown dimColor text={note} />}
              {command !== undefined && <Text dimColor>{command}</Text>}
              <Box flexDirection="row" gap={1}>
                {command !== undefined && (
                  <Button
                    key={`copy-${item.id}`}
                    label="Copy command"
                    onPress={press => {
                      void $.ui.copy({ text: command, surface: press.surface })
                    }}
                  />
                )}
                <Button
                  key={`done-${item.id}`}
                  label="Done"
                  onPress={() => {
                    void change($, l => l.filter(o => o.id !== item.id))
                  }}
                />
              </Box>
            </Box>
          )
        })}
        {list.length > 0 && (
          <Box flexDirection="row" gap={1}>
            <Button
              key="clear"
              label={isArmed ? `Clear all ${list.length}?` : 'Clear all'}
              onPress={() => {
                void (isArmed ? change($, () => []) : update($, armed, () => true))
              }}
            />
            {isArmed && (
              <Button
                key="keep"
                label="Keep"
                onPress={() => {
                  void update($, armed, () => false)
                }}
              />
            )}
          </Box>
        )}
      </Box>
    )
  })
}
