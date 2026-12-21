import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { ModelCompleteInput, ModelCompleteResult, On, SessionUsage } from 'claude-code'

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
    expect(await ui.find({ key: 'master' })).toBeDefined()
    expect(await ui.find({ key: 'undo' })).toBeUndefined()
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

test('Master prompt rewrites the draft with the conversation, and Undo puts it back', async ($, on) => {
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

test('with no conversation yet, Master prompt rewrites the draft alone', async ($, on) => {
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
  { options: { useConversation: false, model: 'haiku' } },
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

test('an empty draft makes no model call', async ($, on) => {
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

test('a draft edited during the rewrite is kept, not overwritten', async ($, on) => {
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

test('a failed model call leaves the draft alone', async ($, on) => {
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

test('a fork that fails at the API falls back to the draft alone, with no token cap on the fork', async ($, on) => {
  engine(on)
  const box = promptBox(on, 'tidy the readme')
  const calls = model(on, e =>
    e.from
      ? { isAnswered: false, reason: 'api-error', status: 400, error: 'max_tokens too low', usage: ZERO }
      : reply('PROMPT\nGoals:\n1. Tidy the README.'),
  )
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'master' })

  expect(calls).toHaveLength(2)
  expect(calls[0]?.from).toBeDefined()
  expect(calls[0]?.maxTokens).toBeUndefined()
  expect(calls[1]?.from).toBeUndefined()
  expect(box.text).toBe('Goals:\n1. Tidy the README.')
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

test('Master prompt asks questions in the box, then turns the answers into simple goals', async ($, on) => {
  engine(on)
  const box = promptBox(on, 'fix login, fix the login bug, also add dark mode')
  let round = 0
  const calls = model(on, () => {
    round += 1
    return round === 1
      ? reply('QUESTIONS\n1. Web or mobile login?\n2. Dark mode for the whole app?')
      : reply('PROMPT\nGoals:\n1. Fix the web login bug.\n2. Add dark mode to the whole app.')
  })
  await start($)

  for (const surface of ['terminal', 'desktop'] as const) {
    round = 0
    calls.length = 0
    box.text = 'fix login, fix the login bug, also add dark mode'
    const ui = await $.ui.mount({ ...BAND, surface })

    // Press 1: the questions land under the draft, an answer line after each.
    await ui.press({ key: 'master' })
    expect(calls[0]?.prompt).toContain('QUESTIONS')
    expect(box.text).toBe(
      'fix login, fix the login bug, also add dark mode\n\n' +
        '── Master prompt questions ── answer after each →, then press Master prompt again\n' +
        '1. Web or mobile login?\n→ \n' +
        '2. Dark mode for the whole app?\n→ ',
    )

    // The person answers in the box, then presses again.
    box.text = box.text.replace('login?\n→ ', 'login?\n→ web').replace('app?\n→ ', 'app?\n→ yes')
    await ui.press({ key: 'master' })
    expect(calls[1]?.prompt).toContain('my answers')
    expect(calls[1]?.prompt).toContain('→ web')
    expect(calls[1]?.prompt).not.toContain('reply with the line QUESTIONS')
    expect(box.text).toBe('Goals:\n1. Fix the web login bug.\n2. Add dark mode to the whole app.')

    // Undo goes back one step: to the answered questions.
    await ui.press({ key: 'undo' })
    expect(box.text).toContain('→ web')
    await ui.unmount()
  }
})

test('a clear draft goes straight to the prompt, and every ask says to dedupe into goals', async ($, on) => {
  engine(on)
  const box = promptBox(on, 'rename foo to bar in src/a.ts, rename foo to bar')
  const calls = model(on, () => reply('PROMPT\nGoals:\n1. Rename foo to bar in src/a.ts.'))
  await start($)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'master' })

  expect(calls[0]?.prompt).toContain('Remove duplicates')
  expect(calls[0]?.prompt).toContain('Goals:')
  expect(box.text).toBe('Goals:\n1. Rename foo to bar in src/a.ts.')
  await ui.unmount()
})
