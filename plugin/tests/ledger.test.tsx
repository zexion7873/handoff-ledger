import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const BAND = {
  plugin: 'handoff-ledger',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 3,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 3 },
    view: {},
  },
} as const

const PANE = {
  plugin: 'handoff-ledger',
  component: 'Pane',
  requestId: 'handoffs',
  props: {
    title: '等你動手',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const DAY = 86_400_000

const engine = (on: On, entries: Record<string, unknown> = {}, now = 0, cwd = () => '/repo', hasStore = true) => {
  if (hasStore) mock.store(on, entries)
  const clock = mock.clock(on, { now })
  on('session.cwd', () => ({ value: cwd() }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const commands: string[] = []
  on('command.register', (_, e) => {
    commands.push(e.name)
    return { value: { command: 'handoffs' } }
  })
  const ui = { calls: [] as string[], titles: [] as string[], commands, clock, isShown: undefined as boolean | undefined, hasHiddenNeighbour: false }
  on('ui.open', (_, e) => {
    ui.calls.push(`open ${e.id}`)
    ui.titles.push(String(e.title))
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    ui.calls.push(`close ${e.id}`)
    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: [
      ...(ui.hasHiddenNeighbour ? [{ id: 'other', title: 'other', isShown: false, isFocused: false, isPlaced: true }] : []),
      ...(ui.isShown === undefined ? [] : [{ id: 'handoffs', title: '等你動手', isShown: ui.isShown, isFocused: false, isPlaced: true }]),
    ],
  }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('ui.render', ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    return Box({ children: Text({ children: 'beneath' }) })
  })
  return ui
}

const shown = async (pane: { findAll: (query: object) => Promise<readonly { type: string; text: string }[]> }) =>
  (await pane.findAll({})).filter(e => e.type === 'Text' || e.type === 'Markdown').map(e => e.text)

const turn = (answer: string, agentId?: string) =>
  ({ answer, durationMs: 0, isAborted: false, turnId: 't', reason: 'answer', ...(agentId ? { agentId } : {}) }) as const

const REPLY = [
  'Done. Two things are yours.',
  '',
  '**等你動手**',
  '- 推上 main（dcg 擋我）',
  '  ```bash',
  '  git push origin main',
  '  ```',
  '```bash',
  'rm -r ~/.claude/mods/old',
  '```',
  '刪掉舊 mod',
  '- 重開 session',
].join('\n')

test('a reply’s hand-off block lands in the band count and the pane', async ($, on) => {
  engine(on)
  expect(await $.turn.complete(turn(REPLY))).toEqual({ text: REPLY })

  for (const surface of ['terminal', 'desktop'] as const) {
    const band = await $.ui.mount({ ...BAND, surface })
    expect((await band.find({ key: 'handoffs' }))?.props.label).toBe('✋ 等你動手 3')
    expect(await band.find({ type: 'Text', text: /^beneath$/ })).toBeDefined()
    await band.unmount()

    const pane = await $.ui.mount({ ...PANE, surface })
    const texts = await shown(pane)
    expect(texts).toEqual([
      '推上 main（dcg 擋我）',
      'git push origin main',
      '刪掉舊 mod',
      'rm -r ~/.claude/mods/old',
      '重開 session',
    ])
    expect(await pane.findAll({ type: 'Button', text: /^Copy command$/ })).toHaveLength(2)
    await pane.unmount()
  }
})

const rows = async (band: { findAll: (query: object) => Promise<readonly { props: Record<string, unknown> }[]> }) =>
  (await band.findAll({ type: 'Box' })).filter(b => b.props.flexDirection === 'row')

test('the button sits on one line with what another mod drew on this row', async ($, on) => {
  engine(on)
  on('ui.render', { component: 'AbovePrompt', plugin: 'handoff-ledger' }, ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    return Box({ children: Text({ children: 'joined' }) })
  })
  await $.turn.complete(turn(REPLY))

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await band.find({ type: 'Text', text: /^joined$/ })).toBeDefined()
  expect(await rows(band)).toHaveLength(1)
  await band.unmount()
})

test('with only the engine beneath, the button is not put in a row', async ($, on) => {
  engine(on)
  await $.turn.complete(turn(REPLY))

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await band.find({ key: 'handoffs' })).toBeDefined()
  expect(await band.find({ type: 'Text', text: /^beneath$/ })).toBeDefined()
  expect(await rows(band)).toHaveLength(0)
  const holders = (await band.findAll({ type: 'Box' })).filter(b => (b as unknown as { children: { type?: string }[] }).children.some(c => c.type === 'engine'))
  expect(holders.map(b => b.props.flexDirection)).toEqual(['column'])
  await band.unmount()
})

test('the button and /handoffs bring the pane forward: one open behind another tab is closed and opened again, any other is only opened', async ($, on) => {
  const ui = engine(on)
  await $.turn.complete(turn(REPLY))
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await band.press({ key: 'handoffs' })
  expect(ui.calls).toEqual(['open handoffs'])

  ui.isShown = true
  await band.press({ key: 'handoffs' })
  expect(ui.calls).toEqual(['open handoffs', 'open handoffs'])

  ui.isShown = false
  await band.press({ key: 'handoffs' })
  expect(ui.calls).toEqual(['open handoffs', 'open handoffs', 'close handoffs', 'open handoffs'])
  await band.unmount()

  ui.calls.length = 0
  const answer = await $.command.run({ command: 'handoffs', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } })
  expect(ui.calls).toEqual(['close handoffs', 'open handoffs'])
  expect(answer).toEqual({ text: 'Hand-off ledger opened.' })
  expect(ui.titles).toEqual(['等你動手', '等你動手', '等你動手', '等你動手'])
})

test('nothing is kept from a reply without the block, or from a subagent’s', async ($, on) => {
  engine(on)
  await $.turn.complete(turn('All done, nothing owed.'))
  await $.turn.complete(turn(REPLY, 'agent-1'))

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await band.find({ key: 'handoffs' })).toBeUndefined()
  expect(await band.find({ type: 'Text', text: /^beneath$/ })).toBeDefined()
  await band.unmount()
})

test('the same item owed twice is kept once', async ($, on) => {
  engine(on)
  await $.turn.complete(turn(REPLY))
  await $.turn.complete(turn('**等你動手**\n重開 session\n跑 agent-sync push'))

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ key: 'handoffs' }))?.props.label).toBe('✋ 等你動手 4')
  await band.unmount()
})

test('an item a reply lists twice is kept once, by its command or else by its exact text', async ($, on) => {
  engine(on)
  await $.turn.complete(turn('**等你動手**\n- reboot\n- log in\n- reboot'))
  await $.turn.complete(turn('**等你動手**\n- sign\n  ```bash\n  make sign\n  ```\n- sign again\n  ```bash\n  make sign\n  ```'))

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['reboot', 'log in', 'sign', 'make sign'])
  await pane.unmount()
})

test('an item reworded around the same command is kept once; a reworded item without one is a new item', async ($, on) => {
  engine(on)
  await $.turn.complete(turn('**等你動手**\n- 重新登入\n  ```bash\n  claude /login\n  ```\n- 上傳預覽圖'))
  await $.turn.complete(turn('**等你動手**\n- 選做，CLI 重登\n  ```bash\n  claude /login\n  ```\n- 上傳預覽圖（合併後）'))

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual([
    '重新登入',
    'claude /login',
    '上傳預覽圖',
    '上傳預覽圖（合併後）',
  ])
  await pane.unmount()
})

test('a new session reads this repo’s ledger, with each item’s age, and Done removes it for good', async ($, on) => {
  const stored = {
    'open:/repo': [
      { id: 'a', at: 0, text: 'old one' },
      { id: 'b', at: 3 * DAY, text: 'fresh one' },
    ],
    'open:/elsewhere': [{ id: 'c', at: 0, text: 'not ours' }],
  }
  engine(on, stored, 3 * DAY + 1000)
  expect(await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })).toEqual({ cwd: '/repo' })

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['old one', '3d ago', 'fresh one'])
  expect((await pane.find({ key: 'done-a' }))?.props.label).toBe('Done')
  await pane.press({ key: 'done-a' })
  expect(await shown(pane)).toEqual(['fresh one'])
  await pane.unmount()

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ key: 'handoffs' }))?.props.label).toBe('✋ 等你動手 1')
  await band.unmount()
})

test('Clear all asks once, Keep backs out, and the second press empties this repo’s ledger only', async ($, on) => {
  const stored = {
    'open:/repo': [
      { id: 'a', at: 0, text: 'one' },
      { id: 'b', at: 0, text: 'two' },
    ],
    'open:/elsewhere': [{ id: 'c', at: 0, text: 'not ours' }],
  }
  let cwd = '/repo'
  engine(on, stored, 0, () => cwd)

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await pane.find({ key: 'clear' }))?.props.label).toBe('Clear all')
  expect(await pane.find({ key: 'keep' })).toBeUndefined()

  await pane.press({ key: 'clear' })
  expect((await pane.find({ key: 'clear' }))?.props.label).toBe('Clear all 2?')
  expect(await shown(pane)).toEqual(['one', 'two'])

  await pane.press({ key: 'keep' })
  expect((await pane.find({ key: 'clear' }))?.props.label).toBe('Clear all')

  await pane.press({ key: 'clear' })
  await pane.press({ key: 'done-a' })
  expect((await pane.find({ key: 'clear' }))?.props.label).toBe('Clear all')
  expect(await shown(pane)).toEqual(['two'])

  await pane.press({ key: 'clear' })
  await pane.press({ key: 'clear' })
  expect(await shown(pane)).toEqual(['Nothing owed.'])
  expect(await pane.find({ key: 'clear' })).toBeUndefined()
  await pane.unmount()

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await band.find({ key: 'handoffs' })).toBeUndefined()
  await band.unmount()

  cwd = '/elsewhere'
  const other = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await other.find({ key: 'handoffs' }))?.props.label).toBe('✋ 等你動手 1')
  await other.unmount()
})

type Ran = { fail?: string; deny?: string; isBackground?: true }
type Bash = { tool: 'Bash'; command: string; agentId?: string }

// `$.tool.call` is typed over every MCP tool connected where the mod last loaded; after a desktop session that is too deep for tsc.
const call = ($: { tool: { call: unknown } }, command: string, agentId?: string) =>
  ($.tool.call as (input: Bash) => Promise<unknown>)({ tool: 'Bash', command, ...(agentId ? { agentId } : {}) })

const shell = (on: On, runs: Record<string, Ran> = {}) =>
  on('tool.call', (_, e) => {
    const ran = runs[e.tool === 'Bash' ? e.command : ''] ?? {}
    if (ran.deny !== undefined) return { deny: ran.deny }
    if (ran.fail !== undefined) return { result: ran.fail, text: ran.fail, isError: true as const }
    return { result: { stdout: 'ran', stderr: '', interrupted: false, ...(ran.isBackground && { backgroundTaskId: 'b1' }) } }
  })

const OWED = {
  'open:/repo': [
    { id: 'a', at: 0, text: 'push it', command: 'git push origin main' },
    { id: 'b', at: 0, text: 'log in', command: 'claude /login' },
    { id: 'c', at: 0, text: 'restart the app' },
  ],
  'open:/elsewhere': [{ id: 'd', at: 0, text: 'not ours', command: 'git push origin main' }],
}

test('a Bash run of an item’s own command that succeeds checks that item off, in this repo only, and hands the result on', async ($, on) => {
  let cwd = '/repo'
  engine(on, OWED, 0, () => cwd)
  shell(on)

  expect(await call($, ' git push origin main\n', 'agent-1')).toMatchObject({ result: { stdout: 'ran' } })

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['log in', 'claude /login', 'restart the app'])
  await pane.unmount()

  cwd = '/elsewhere'
  const other = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await other.find({ key: 'handoffs' }))?.props.label).toBe('✋ 等你動手 1')
  await other.unmount()
})

test('a run that failed, was refused, or only holds the command checks nothing off; nor does one matching an item’s text', async ($, on) => {
  engine(on, OWED)
  shell(on, {
    'git push origin main': { fail: 'Exit code 1\nrejected' },
    'claude /login': { deny: 'not allowed' },
    'restart the app': {},
  })
  await call($, 'git push origin main')
  await call($, 'claude /login')
  await call($, 'cd /repo && git push origin main')
  await call($, 'git push origin main --force-with-lease')
  await call($, 'git push')
  await call($, 'restart the app')

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ key: 'handoffs' }))?.props.label).toBe('✋ 等你動手 3')
  await band.unmount()
})

test('a command still running in the background is not a command that succeeded', async ($, on) => {
  engine(on, OWED)
  shell(on, { 'git push origin main': { isBackground: true } })
  await call($, 'git push origin main')

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ key: 'handoffs' }))?.props.label).toBe('✋ 等你動手 3')
  await band.unmount()
})

test('an item a reply adds while a run checks another off is kept', async ($, on) => {
  engine(on, OWED)
  shell(on)
  await Promise.all([call($, 'git push origin main'), $.turn.complete(turn('**等你動手**\n- 上傳預覽圖'))])

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['log in', 'claude /login', 'restart the app', '上傳預覽圖'])
  await pane.unmount()
})

test('an item’s text and reason are drawn as markdown, its command as written', async ($, on) => {
  engine(on, { 'open:/repo': [{ id: 'a', at: 0, text: '按 `Done`', note: '見 `README`', command: 'echo `date`' }] }, 2 * DAY)

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await pane.findAll({ type: 'Markdown' })).map(m => m.text)).toEqual(['按 `Done`', '見 `README`'])
  expect((await pane.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['2d ago', 'echo `date`'])
  await pane.unmount()
})

test('in a bulleted block an unmarked line is the why of the item above it', async ($, on) => {
  engine(on)
  await $.turn.complete(
    turn(
      [
        '**等你動手**',
        '- 重開 app',
        '  ```bash',
        '  open -a Claude',
        '  ```',
        '  新版才載得到',
        '- 上傳社群預覽圖',
        '',
        '就這兩件。',
      ].join('\n'),
    ),
  )

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ key: 'handoffs' }))?.props.label).toBe('✋ 等你動手 2')
  await band.unmount()

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual([
    '重開 app',
    '新版才載得到',
    'open -a Claude',
    '上傳社群預覽圖',
    '就這兩件。',
  ])
  await pane.unmount()
})

test('a bulleted line after a fence that started its own item is an item of its own, not that fence’s name', async ($, on) => {
  engine(on)
  shell(on)
  await $.turn.complete(
    turn(['**等你動手**', '- sign the build', '  ```bash', '  make sign', '  ```', '```bash', 'make ship', '```', '- reboot'].join('\n')),
  )

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['sign the build', 'make sign', 'make ship', 'reboot'])
  // Running the fence's command is no proof that the line after it was done.
  await call($, 'make ship')
  expect(await shown(pane)).toEqual(['sign the build', 'make sign', 'reboot'])
  await pane.unmount()
})

test('a fence under the heading, or a second one under an item, is not named by the bulleted line after it', async ($, on) => {
  engine(on)
  await $.turn.complete(turn(['**等你動手**', '```bash', 'make ship', '```', '- reboot', '  ```bash', '  sudo reboot', '  ```'].join('\n')))
  await $.turn.complete(turn(['**等你動手**', '- sign', '  ```bash', '  make a', '  ```', '  ```bash', '  make b', '  ```', '- log in'].join('\n')))

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['make ship', 'reboot', 'sudo reboot', 'sign', 'make a', 'make b', 'log in'])
  await pane.unmount()
})

test('two folders of the same name keep separate ledgers', async ($, on) => {
  const stored = { 'open:/a/app': [{ id: 'a', at: 0, text: 'ours' }], 'open:/b/app': [{ id: 'b', at: 0, text: 'theirs' }] }
  engine(on, stored, 0, () => '/a/app')
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['ours'])
  await pane.unmount()
})

test('a run that differs from an item’s command in case or in the spaces inside it checks nothing off', async ($, on) => {
  engine(on, OWED)
  shell(on)
  await call($, 'Git push origin main')
  await call($, 'git push  origin main')
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['push it', 'git push origin main', 'log in', 'claude /login', 'restart the app'])
  await pane.unmount()
})

test('a fence straight under the heading starts an item, named by the unbulleted line after it', async ($, on) => {
  engine(on)
  await $.turn.complete(turn('**等你動手**\n```bash\nmake ship\n```\nship the release'))
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['ship the release', 'make ship'])
  await pane.unmount()
})

test('a line that only starts with the heading is not the heading', async ($, on) => {
  engine(on)
  await $.turn.complete(turn('**等你動手** none\n- not an item'))
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['Nothing owed.'])
  await pane.unmount()
})

test('the heading option decides which block is kept and names the band', { options: { heading: '## Your turn' } }, async ($, on) => {
  engine(on)
  await $.turn.complete(turn('**等你動手**\n- not kept'))
  await $.turn.complete(turn('Done.\n\n## Your turn\n- push the branch'))

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ key: 'handoffs' }))?.props.label).toBe('✋ Your turn 1')
  await band.unmount()
})

test('a session started in another folder and then moved to a repo shows that repo’s ledger', async ($, on) => {
  let cwd = '/spare'
  engine(on, { 'open:/repo': [{ id: 'a', at: 0, text: 'owed here' }] }, 0, () => cwd)
  await $.session.start({ cwd: '/spare', surface: 'desktop', isInteractive: true })
  cwd = '/repo'

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ key: 'handoffs' }))?.props.label).toBe('✋ 等你動手 1')
  await band.unmount()
})

test('a session registers /handoffs', async ($, on) => {
  const ui = engine(on)
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  expect(ui.commands).toEqual(['handoffs'])
})

test('another command and another pane are left alone, and a hidden pane that is not the ledger’s closes nothing', async ($, on) => {
  const ui = engine(on, OWED)
  on('command.run', () => ({ text: 'theirs' }))

  expect(await $.command.run({ command: 'other', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } })).toEqual({ text: 'theirs' })
  expect(ui.calls).toEqual([])

  const other = await $.ui.mount({ ...PANE, requestId: 'other', surface: 'desktop' })
  expect(await shown(other)).toEqual(['beneath'])
  expect(await other.findAll({ type: 'Button' })).toHaveLength(0)
  await other.unmount()

  ui.isShown = true
  ui.hasHiddenNeighbour = true
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await band.press({ key: 'handoffs' })
  expect(ui.calls).toEqual(['open handoffs'])
  await band.unmount()
})

test('the button gives way to a survey, and what is beneath stays', async ($, on) => {
  engine(on, OWED)

  const band = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true }, surface: 'desktop' })
  expect(await band.find({ key: 'handoffs' })).toBeUndefined()
  expect(await band.find({ type: 'Text', text: /^beneath$/ })).toBeDefined()
  await band.unmount()
})

test('a button and a pane already on screen show what a later reply adds', async ($, on) => {
  engine(on)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await band.find({ key: 'handoffs' })).toBeUndefined()
  expect(await shown(pane)).toEqual(['Nothing owed.'])

  await $.turn.complete(turn('**等你動手**\n- 上傳預覽圖'))
  expect((await band.find({ key: 'handoffs' }))?.props.label).toBe('✋ 等你動手 1')
  expect(await shown(pane)).toEqual(['上傳預覽圖'])
  await band.unmount()
  await pane.unmount()
})

test('only what follows the last line that is exactly the heading is kept, spaces around it aside', async ($, on) => {
  engine(on)
  await $.turn.complete(
    turn(['End with **等你動手**.', '**等你動手**', '- quoted example', '', '  **等你動手**  ', '- real one', '- 貼上 **等你動手** 這一行'].join('\n')),
  )

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['real one', '貼上 **等你動手** 這一行'])
  await pane.unmount()
})

test('star and numbered lines are items, without their markers', async ($, on) => {
  engine(on)
  await $.turn.complete(turn(['**等你動手**', '* star', '1. one', '10. ten', '-  wide'].join('\n')))

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['star', 'one', 'ten', 'wide'])
  await pane.unmount()
})

test('in a block with no bullets every line is an item, kept as written', async ($, on) => {
  engine(on)
  await $.turn.complete(turn(['**等你動手**', '**重啟** app', '-v 旗標要拿掉', '改 a - b', '2.5 版要升', '`brew upgrade` 一下'].join('\n')))

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['**重啟** app', '-v 旗標要拿掉', '改 a - b', '2.5 版要升', '`brew upgrade` 一下'])
  await pane.unmount()
})

test('a command of several lines keeps its line breaks, blank lines and indentation inside the fence', async ($, on) => {
  engine(on)
  await $.turn.complete(turn(['**等你動手**', '- write it', '  ```bash', "  cat > a <<'E'", '    indented', '', '  last', 'E', '  ```'].join('\n')))

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['write it', "cat > a <<'E'\n  indented\n\nlast\nE"])
  await pane.unmount()
})

test('every unmarked line under a bulleted item is part of its why', async ($, on) => {
  engine(on)
  await $.turn.complete(turn(['**等你動手**', '- deploy', '  the token expires tonight', '  and only you hold it'].join('\n')))

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['deploy', 'the token expires tonight and only you hold it'])
  await pane.unmount()
})

test('Done removes the pressed item only, though others share its text or its reply', async ($, on) => {
  const ui = engine(on)
  await $.turn.complete(turn(['**等你動手**', '- 重跑', '  ```', '  make a', '  ```', '- 重跑', '  ```', '  make b', '  ```'].join('\n')))
  await ui.clock.advance(1000)
  await $.turn.complete(turn('**等你動手**\n- 第三件'))

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const first = await pane.find({ type: 'Button', text: /^Done$/ })
  await pane.press({ key: String(first?.key) })
  expect(await shown(pane)).toEqual(['重跑', 'make b', '第三件'])
  await pane.unmount()
})

test('an item’s age counts from the reply that left it', async ($, on) => {
  const ui = engine(on, {}, 3 * DAY)
  await $.turn.complete(turn('**等你動手**\n- 上傳預覽圖'))

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['上傳預覽圖'])
  await pane.unmount()

  await ui.clock.advance(DAY)
  const later = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(later)).toEqual(['上傳預覽圖', '1d ago'])
  await later.unmount()
})

test('an age is counted in whole days, from the first full one', async ($, on) => {
  const stored = {
    'open:/repo': [
      { id: 'a', at: DAY, text: 'a day' },
      { id: 'b', at: DAY + 1, text: 'just short of a day' },
      { id: 'c', at: 1, text: 'just short of two' },
    ],
  }
  engine(on, stored, 2 * DAY)

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['a day', '1d ago', 'just short of a day', 'just short of two', '1d ago'])
  await pane.unmount()
})

test('Copy command puts that item’s command on the clipboard of the surface pressed', async ($, on) => {
  engine(on, OWED)
  const copied: unknown[] = []
  on('ui.copy', (_, e) => {
    copied.push({ text: e.text, surface: e.surface })
    return { value: { isCopied: true } }
  })

  for (const surface of ['desktop', 'terminal'] as const) {
    const pane = await $.ui.mount({ ...PANE, surface })
    await pane.press({ key: 'copy-b' })
    await pane.unmount()
  }
  expect(copied).toEqual([
    { text: 'claude /login', surface: 'desktop' },
    { text: 'claude /login', surface: 'terminal' },
  ])
})

test('spaces around an item’s command do not keep its run from checking it off', async ($, on) => {
  engine(on, { 'open:/repo': [{ id: 'a', at: 0, text: 'push it', command: '  git push origin main  ' }] })
  shell(on)
  await call($, 'git push origin main')

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await band.find({ key: 'handoffs' })).toBeUndefined()
  await band.unmount()
})

test('another tool running an item’s command checks nothing off', async ($, on) => {
  engine(on, OWED)
  shell(on)
  await ($.tool.call as (input: { tool: 'Monitor'; command: string }) => Promise<unknown>)({ tool: 'Monitor', command: 'git push origin main' })

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ key: 'handoffs' }))?.props.label).toBe('✋ 等你動手 3')
  await band.unmount()
})

test('a reply with nothing owed and a run of no item’s command leave an armed Clear all armed', async ($, on) => {
  engine(on, OWED)
  shell(on)

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'clear' })
  await $.turn.complete(turn('All done, nothing owed.'))
  expect((await pane.find({ key: 'clear' }))?.props.label).toBe('Clear all 3?')
  await call($, 'ls')
  expect((await pane.find({ key: 'clear' }))?.props.label).toBe('Clear all 3?')
  await pane.unmount()
})

test('a stored value that is not a list reads as an empty ledger', async ($, on) => {
  engine(on, { 'open:/repo': 'junk' })

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await band.find({ key: 'handoffs' })).toBeUndefined()
  await band.unmount()
})

test('two replies that finish together both keep their items', async ($, on) => {
  engine(on)
  await Promise.all([$.turn.complete(turn('**等你動手**\n- 甲')), $.turn.complete(turn('**等你動手**\n- 乙'))])

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toEqual(['甲', '乙'])
  await pane.unmount()
})

test('a write that fails does not stop the ones after it', async ($, on) => {
  engine(on, {}, 0, undefined, false)
  const data: Record<string, unknown> = {}
  let failures = 1
  on('store.get', (_, e) => ({ value: data[e.key] }))
  on('store.set', (_, e) => {
    if (failures-- > 0) throw new Error('disk full')
    data[e.key] = e.value
    return { value: undefined }
  })
  await $.turn.complete(turn('**等你動手**\n- 甲'))
  await $.turn.complete(turn('**等你動手**\n- 乙'))

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await shown(pane)).toContain('乙')
  await pane.unmount()
})

test('the heading option is matched with its surrounding spaces trimmed, and named without the markdown around it', { options: { heading: '  __Your_turn #2__  ' } }, async ($, on) => {
  engine(on)
  await $.turn.complete(turn('__Your_turn #2__\n- push the branch'))

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ key: 'handoffs' }))?.props.label).toBe('✋ Your_turn #2 1')
  await band.unmount()
})
