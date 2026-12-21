import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type {
  ModelCompleteInput,
  ModelCompleteResult,
  On,
  SessionContextBreakdown,
  SessionUsage,
} from 'claude-code'

import { isBigPrompt, limitDetails, timeLeft, warningsFor } from '../hooks/register'

const T0 = 1_000_000_000
const MIN = 60_000
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

const BAND = {
  plugin: 'modbar',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const USAGE: SessionUsage = {
  startedAt: T0,
  context: { tokens: 84_000, window: 200_000, percent: 42 },
  rateLimits: [
    { kind: 'five_hour', percentUsed: 63.5 },
    { kind: 'seven_day', percentUsed: 12 },
  ],
  promptCache: { isWarm: true, ttl: '1h', expiresAt: T0 + 42 * MIN - 1000 },
}

const ZERO = {
  input_tokens: 1,
  output_tokens: 1,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
}

/** The engine beneath the mod: its figures, clock and session start. */
function engine(on: On, usage: SessionUsage = USAGE) {
  const clock = mock.clock(on, { now: T0 })
  on('session.usage', () => ({ value: usage }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.measure', (_, e) => ({ changed: e.changed }))

  return clock
}

/** Starts the session, once every hook beneath the mod is registered. */
async function start($: Engine) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
}

/** The model beneath the mod, answering every call with `answer`. */
function model(on: On, answer: (e: ModelCompleteInput) => ModelCompleteResult) {
  const calls: ModelCompleteInput[] = []
  on('model.complete', (_, e) => {
    calls.push(e)
    return { value: answer(e) }
  })

  return calls
}

/** Master prompt is off by default; these tests turn it on. */
const ON = { options: { masterPrompt: true } }

const reply = (text: string): ModelCompleteResult => ({ isAnswered: true, text, usage: ZERO })

/** A prompt box in memory, with every fill recorded. */
function promptBox(on: On, initial: string) {
  const box = { text: initial, fills: [] as string[] }
  on('prompt.read', () => ({ value: { text: box.text, cursor: box.text.length } }))
  on('prompt.fill', (_, e) => {
    box.fills.push(e.text)
    box.text = e.text

    return { isFilled: true, text: e.text, cursor: e.text.length }
  })

  return box
}

test('the bar shows context, 5h and 7d rings and a warm cache, on every surface', async ($, on) => {
  engine(on)
  await start($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })

    expect(await ui.find({ type: 'Text', text: /42%/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /64%/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /12%/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /warm.*42m/ })).toBeDefined()
    expect(await ui.find({ key: 'master' })).toBeUndefined() // off by default
    expect(await ui.find({ key: 'undo' })).toBeUndefined()
    await ui.unmount()
  }
})

test('Master prompt is off by default: no button, no model call', async ($, on) => {
  engine(on)
  promptBox(on, 'a draft')
  const calls = model(on, () => reply('x'))
  await start($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ key: 'master' })).toBeUndefined()
    await ui.unmount()
  }
  expect(calls).toHaveLength(0)
})

test('turned on in config, the Master prompt button shows on every surface', ON, async ($, on) => {
  engine(on)
  await start($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ key: 'master' })).toBeDefined()
    await ui.unmount()
  }
})

test('the cache counts down by itself and turns cold after it expires', async ($, on) => {
  const clock = engine(on)
  await start($)

  const expectText = async (text: RegExp) => {
    for (const surface of ['terminal', 'desktop'] as const) {
      const ui = await $.ui.mount({ ...BAND, surface })
      expect(await ui.find({ type: 'Text', text })).toBeDefined()
      await ui.unmount()
    }
  }

  await expectText(/warm.*42m/)
  await clock.advance(30 * MIN)
  await expectText(/warm.*12m/)
  await clock.advance(13 * MIN)
  await expectText(/cold/)
})

test('a new measurement from the engine moves the rings', async ($, on) => {
  engine(on)
  await start($)
  await $.session.measure({
    context: { tokens: 180_000, window: 200_000, percent: 90 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 99 }],
    changed: ['context', 'rateLimits', 'promptCache'],
  })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /90%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /99%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /cold/ })).toBeDefined()
  await ui.unmount()
})

test('before any figures exist, the bar shows dashes and a cold cache', async ($, on) => {
  engine(on, { startedAt: T0, context: { window: 200_000 }, rateLimits: [] })
  await start($)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: /–/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /cold/ })).toBeDefined()
    await ui.unmount()
  }
})

test('Master prompt rewrites the draft with the conversation, and Undo puts it back', ON, async ($, on) => {
  engine(on)
  const box = promptBox(on, '')
  const calls = model(on, () => reply('```\nFind and fix the login bug, then add a test.\n```'))
  await start($)

  for (const surface of ['terminal', 'desktop'] as const) {
    box.text = 'fix the login bug'
    calls.length = 0
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'master' })

    expect(calls.length).toBe(1)
    expect(calls[0]?.from).toBeDefined() // read the conversation
    expect(calls[0]?.prompt).toContain('fix the login bug')
    expect(box.text).toBe('Find and fix the login bug, then add a test.')

    await ui.press({ key: 'undo' })
    expect(box.text).toBe('fix the login bug')
    expect(await ui.find({ key: 'undo' })).toBeUndefined()
    await ui.unmount()
  }
})

test('with no conversation yet, Master prompt rewrites the draft alone', ON, async ($, on) => {
  engine(on, { ...USAGE, context: { window: 200_000 } })
  const box = promptBox(on, 'build a todo app')
  const calls = model(on, () => reply('Build a complete todo app with tests.'))
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'master' })

  expect(calls[0]?.from).toBeUndefined()
  expect(calls[0]?.model).toBe('opus')
  expect(box.text).toBe('Build a complete todo app with tests.')
  await ui.unmount()
})

test(
  'the model option picks the model for a standalone rewrite',
  { options: { masterPrompt: true, useConversation: false, model: 'haiku' } },
  async ($, on) => {
    engine(on)
    promptBox(on, 'draft')
    const calls = model(on, () => reply('Better draft'))
    await start($)

    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await ui.press({ key: 'master' })

    expect(calls[0]?.from).toBeUndefined()
    expect(calls[0]?.model).toBe('haiku')
    await ui.unmount()
  },
)

test('an empty draft makes no model call', ON, async ($, on) => {
  engine(on)
  promptBox(on, '   ')
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  const calls = model(on, () => reply('x'))
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'master' })

  expect(calls.length).toBe(0)
  expect(toasts[0]).toContain('Type a draft')
  await ui.unmount()
})

test('a draft edited during the rewrite is kept, not overwritten', ON, async ($, on) => {
  engine(on)
  const box = promptBox(on, 'first draft')
  model(on, () => {
    box.text = 'first draft, edited' // the person typed while it ran
    return reply('Rewritten')
  })
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'master' })

  expect(box.fills).toEqual([])
  expect(box.text).toBe('first draft, edited')
  await ui.unmount()
})

test('a failed model call leaves the draft alone', ON, async ($, on) => {
  engine(on)
  const box = promptBox(on, 'keep me')
  model(on, () => ({
    isAnswered: false,
    reason: 'api-error',
    status: 529,
    error: 'overloaded',
    usage: ZERO,
  }))
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'master' })

  expect(box.fills).toEqual([])
  expect(await ui.find({ key: 'undo' })).toBeUndefined()
  await ui.unmount()
})

test('a fork that fails at the API falls back to the draft alone, with no token cap on the fork', ON, async ($, on) => {
  engine(on)
  const box = promptBox(on, 'tidy the readme')
  const calls = model(on, e =>
    e.from
      ? { isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: ZERO }
      : reply('Tidy the README.'),
  )
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'master' })

  expect(calls).toHaveLength(2)
  expect(calls[0]?.from).toBeDefined()
  expect(calls[0]?.maxTokens).toBeUndefined()
  expect(calls[1]?.from).toBeUndefined()
  expect(box.text).toBe('Tidy the README.')
  await ui.unmount()
})

test('the bar yields to a survey', async ($, on) => {
  engine(on)
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  await start($)

  const ui = await $.ui.mount({
    ...BAND,
    props: { ...BAND.props, hasSurvey: true },
    surface: 'terminal',
  })
  expect(await ui.find({ type: 'Text', text: /engine/ })).toBeDefined()
  expect(await ui.find({ key: 'master' })).toBeUndefined()
  await ui.unmount()
})

test('one press turns a messy draft into a short, plain prompt', ON, async ($, on) => {
  engine(on)
  const box = promptBox(on, 'fix login, fix the login bug, also add dark mode')
  const calls = model(on, () =>
    reply('```\nFix the login bug and add dark mode.\n- Login: web app.\n```'),
  )
  await start($)

  for (const surface of ['terminal', 'desktop'] as const) {
    calls.length = 0
    box.text = 'fix login, fix the login bug, also add dark mode'
    const ui = await $.ui.mount({ ...BAND, surface })

    await ui.press({ key: 'master' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.prompt).toContain('Plain, everyday words')
    expect(calls[0]?.prompt).toContain('Say each thing once')
    expect(calls[0]?.prompt).not.toContain('QUESTIONS')
    expect(box.text).toBe('Fix the login bug and add dark mode.\n- Login: web app.')

    await ui.press({ key: 'undo' })
    expect(box.text).toBe('fix login, fix the login bug, also add dark mode')
    await ui.unmount()
  }
})

// Warnings ------------------------------------------------------------------

const BIG = 'Do this:\n- refactor auth\n- add tests\n- update docs'

test('a big prompt is long, has attachments, or lists several tasks', () => {
  expect(isBigPrompt('fix the typo')).toBe(false)
  expect(isBigPrompt('x'.repeat(1500))).toBe(true)
  expect(isBigPrompt('look', 1)).toBe(true)
  expect(isBigPrompt(BIG)).toBe(true)
})

test('limit warning: only at 90% or more and only for a big prompt', () => {
  expect(warningsFor({ fiveHour: 89 }, { text: BIG })).toEqual([])
  expect(warningsFor({ fiveHour: 95 }, { text: 'small' })).toEqual([])
  const w = warningsFor({ fiveHour: 20, sevenDay: 91 }, { text: BIG })
  expect(w).toHaveLength(1)
  expect(w[0]?.text).toContain('7-day limit is at 91%')
  // passed at 91: quiet until 96
  expect(warningsFor({ sevenDay: 93 }, { text: BIG }, { limitAt: 91, contextAt: null })).toEqual([])
  expect(warningsFor({ sevenDay: 96 }, { text: BIG }, { limitAt: 91, contextAt: null })).toHaveLength(1)
})

test('context warning: from 300k tokens, again every 100k once passed', () => {
  expect(warningsFor({ contextTokens: 299_000 }, { text: 'hi' })).toEqual([])
  const w = warningsFor({ contextTokens: 312_000 }, { text: 'hi' })
  expect(w[0]?.text).toContain('312k')
  expect(w[0]?.text).toContain('handoff')
  expect(warningsFor({ contextTokens: 350_000 }, { text: 'hi' }, { limitAt: null, contextAt: 312_000 })).toEqual([])
  expect(warningsFor({ contextTokens: 412_000 }, { text: 'hi' }, { limitAt: null, contextAt: 312_000 })).toHaveLength(1)
})

/** The engine beneath the mod taking prompts in. */
function core(on: On) {
  const entered: string[] = []
  on('prompt.submit', (_, e) => {
    entered.push(e.text)
    return { text: e.text }
  })
  return entered
}

const COMPOSER = { kind: 'composer' } as const

test('a warned prompt is held once, put back in the box, and sent on Enter again', async ($, on) => {
  const clock = engine(on, { ...USAGE, context: { tokens: 320_000, window: 1_000_000, percent: 32 } })
  const box = promptBox(on, '')
  const entered = core(on)
  const calls = model(on, () => reply('x'))
  await start($)

  const first = await $.prompt.submit({ text: 'keep going', wait: false, origin: COMPOSER })
  expect(first.drop).toContain('320k')
  expect(first.drop).toContain('Enter again')
  expect(entered).toEqual([])
  await clock.advance(100)
  expect(box.text).toBe('keep going')

  const second = await $.prompt.submit({ text: 'keep going', wait: false, origin: COMPOSER })
  expect(second.drop).toBeUndefined()
  expect(entered).toEqual(['keep going'])

  // passed: the next prompt goes straight through
  await $.prompt.submit({ text: 'and more', wait: false, origin: COMPOSER })
  expect(entered).toEqual(['keep going', 'and more'])
  expect(calls).toHaveLength(0) // no model call
})

test('the bar shows a handoff hint past 300k', async ($, on) => {
  engine(on, { ...USAGE, context: { tokens: 320_000, window: 1_000_000, percent: 32 } })
  await start($)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: /320k.*write a handoff/ })).toBeDefined()
    await ui.unmount()
  }
})

test('warnings can be turned off', { options: { warnings: false } }, async ($, on) => {
  engine(on, { ...USAGE, context: { tokens: 320_000, window: 1_000_000, percent: 32 } })
  const entered = core(on)
  await start($)
  const r = await $.prompt.submit({ text: 'go', wait: false, origin: COMPOSER })
  expect(r.drop).toBeUndefined()
  expect(entered).toEqual(['go'])
})

// Hover details ---------------------------------------------------------------

const HOUR = 60 * MIN

const DETAILED: SessionUsage = {
  ...USAGE,
  context: {
    ...USAGE.context,
    breakdown: {
      categories: [
        { name: 'Messages', tokens: 60_000, color: 'x', isDeferred: false, kind: 'used' },
        { name: 'System tools', tokens: 15_000, color: 'x', isDeferred: false, kind: 'used' },
        { name: 'System prompt', tokens: 4_000, color: 'x', isDeferred: false, kind: 'used' },
        { name: 'Memory files', tokens: 3_000, color: 'x', isDeferred: false, kind: 'used' },
        { name: 'Skills', tokens: 2_000, color: 'x', isDeferred: false, kind: 'used' },
        { name: 'Free space', tokens: 116_000, color: 'x', isDeferred: false, kind: 'free' },
      ],
      autoCompactThreshold: 167_000,
    } as unknown as SessionContextBreakdown,
  },
  rateLimits: [
    { kind: 'five_hour', percentUsed: 63.5, resetsAt: new Date(T0 + 2 * HOUR + 14 * MIN).toISOString() },
    { kind: 'seven_day', percentUsed: 12, resetsAt: new Date(T0 + 3 * 24 * HOUR + 5 * HOUR).toISOString() },
  ],
  cost: { usd: 1.234 },
}

test('hovering a ring shows its details: context used and its biggest parts, limits with reset time', async ($, on) => {
  engine(on, DETAILED)
  await start($)

  for (const surface of ['terminal', 'desktop', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: /84k of 200k tokens used \(42%\), 116k left/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Messages 60k · System tools 15k · System prompt 4k · Memory files 3k · Other 2k/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Auto-compacts at about 167k/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /5-hour limit: 64% used, 36% left/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Resets in 2h 14m/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Resets in 3d 5h/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /\$1\.23 at API prices/ })).toBeDefined()

    // Hidden until hovered: each detail box is revealed by its ring's scope.
    const drawn = JSON.stringify(await ui.drawn())
    for (const scope of ['modbar-ctx', 'modbar-5h', 'modbar-7d']) {
      expect(drawn).toContain(`"hover":{"scope":"${scope}","display":"flex"}`)
    }
    expect(drawn).toContain('"display":"none"')
    await ui.unmount()
  }
})

test('on the phone, a tap on a ring shows its details; tapping again, Hide or sending closes them', async ($, on) => {
  engine(on, DETAILED)
  core(on)
  await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'mobile' })
  expect(await ui.find({ type: 'Text', text: /Resets in/ })).toBeUndefined() // closed at first

  await ui.press({ key: 'tap-5h' })
  expect(await ui.find({ type: 'Text', text: /Resets in 2h 14m/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /84k of 200k/ })).toBeUndefined()

  await ui.press({ key: 'tap-ctx' }) // another ring switches
  expect(await ui.find({ type: 'Text', text: /84k of 200k/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Resets in/ })).toBeUndefined()

  await ui.press({ key: 'tap-ctx' }) // the same ring closes
  expect(await ui.find({ type: 'Text', text: /84k of 200k/ })).toBeUndefined()

  await ui.press({ key: 'tap-7d' })
  await ui.press({ key: 'tap-hide' })
  expect(await ui.find({ type: 'Text', text: /Resets in/ })).toBeUndefined()

  await ui.press({ key: 'tap-7d' })
  await $.prompt.submit({ text: 'hi', wait: false, origin: COMPOSER })
  expect(await ui.find({ type: 'Text', text: /Resets in/ })).toBeUndefined()
  await ui.unmount()
})

test('hover details say plainly when there is no reading yet', async ($, on) => {
  engine(on, { startedAt: T0, context: { window: 200_000 }, rateLimits: [] })
  await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Context: no reading yet/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /5-hour limit: no reading yet/ })).toBeDefined()
  await ui.unmount()
})

test('time left reads short', () => {
  expect(timeLeft(45 * MIN)).toBe('45m')
  expect(timeLeft(2 * HOUR + 14 * MIN)).toBe('2h 14m')
  expect(timeLeft(3 * 24 * HOUR + 5 * HOUR)).toBe('3d 5h')
  expect(timeLeft(-5)).toBe('0m')
  expect(limitDetails('7-day', { sevenDay: 12 }, T0)[0]).toBe('7-day limit: 12% used, 88% left')
})
