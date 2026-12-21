import { atom, read, update } from 'claude-code'
import type {
  EngineInterface,
  Register,
  SessionContextUsage,
  SessionPromptCache,
  SessionRateLimit,
} from 'claude-code'

import type { Gauges, Master } from '../types'

// What the bar draws. Kept in $.state so a redraw follows every write.
const gauges = atom({ plugin: 'modbar', key: 'gauges' } as const, {} as Gauges)
const now = atom({ plugin: 'modbar', key: 'now' } as const, 0)
const master = atom({ plugin: 'modbar', key: 'master' } as const, {
  isBusy: false,
  original: null,
} as Master)

type $ = EngineInterface

/** Reads the engine's own figures into the shape the bar draws. */
export function toGauges(figures: {
  context: SessionContextUsage
  rateLimits: readonly SessionRateLimit[]
  promptCache?: SessionPromptCache
}): Gauges {
  const limit = (kind: string) =>
    figures.rateLimits.find(r => r.kind === kind)?.percentUsed
  const cache = figures.promptCache

  return {
    context: figures.context.percent,
    fiveHour: limit('five_hour'),
    sevenDay: limit('seven_day'),
    cacheExpiresAt: cache?.isWarm ? cache.expiresAt : undefined,
  }
}

/** Minutes of warm cache left, or null when cold. */
export function cacheMinutesLeft(expiresAt: number | undefined, at: number) {
  if (expiresAt === undefined || expiresAt <= at) {
    return null
  }

  return Math.ceil((expiresAt - at) / 60_000)
}

/** The line that starts the questions Master prompt puts in the box. */
export const QUESTIONS_MARK = '── Master prompt questions ──'
const ANSWER = '→ '

/** How the final prompt is written, the same in both rounds. */
const SHAPE = [
  'Write the prompt like this, and keep it simple:',
  '- Remove duplicates: merge every point that says the same thing, so each idea appears once.',
  '- "Goals:" then a numbered list, one short line per goal, in plain words.',
  '- "Details:" then bullets, only for constraints, names or specifics I actually gave. Leave it out if there are none.',
  '- Keep my names, paths, numbers and quotes exactly as written. Add no new requirements, no filler, no headings beyond these.',
]

/**
 * The instructions for one press. With no questions in the draft yet, the
 * model may ask; once the draft holds answered questions, it writes the prompt.
 */
export function masterAsk(draft: string, withConversation: boolean) {
  const isAnswerRound = draft.includes(QUESTIONS_MARK)
  const context = withConversation
    ? 'Use what this conversation already settled; never ask about that.'
    : 'Do not invent facts, file names or numbers I did not give.'

  const round = isAnswerRound
    ? [
        'Below is my rough request, followed by your questions and my answers (after each →).',
        'Use the answers. Where an answer is blank, make a sensible choice and add it as a "Details:" bullet starting "Assumed:".',
        'Reply with the line PROMPT, then the prompt.',
      ]
    : [
        'Below is my rough request, typed as it came to mind.',
        'If something is unclear enough that a wrong guess would waste work, reply with the line QUESTIONS, then a numbered list of at most 5 short questions. Ask only what truly matters; skip what you can reasonably assume.',
        'Otherwise reply with the line PROMPT, then the prompt.',
      ]

  return [
    'Turn my request into a clean prompt that I will send you as my next message. Do not do the work and do not call any tool.',
    context,
    '',
    ...round,
    '',
    ...SHAPE,
    '',
    '<request>',
    draft,
    '</request>',
  ].join('\n')
}

/** What the model answered: questions to put in the box, or the prompt. */
export type MasterReply = { kind: 'questions'; questions: string[] } | { kind: 'prompt'; text: string }

/** Reads the model's reply, forgiving the wrappers a model sometimes adds. */
export function parseReply(text: string): MasterReply {
  let out = text.trim()
  const fence = /^```[a-zA-Z]*\n([\s\S]*?)\n```$/.exec(out)
  if (fence?.[1] !== undefined) out = fence[1].trim()

  const head = /^(QUESTIONS|PROMPT):?[ \t]*\n?/i.exec(out)
  const body = head ? out.slice(head[0].length).trim() : out

  if (head?.[1]?.toUpperCase() === 'QUESTIONS') {
    const questions = body
      .split('\n')
      .map(line => line.replace(/^\s*(\d+[.)]|[-*])\s*/, '').trim())
      .filter(line => line.length > 0)
    if (questions.length > 0) return { kind: 'questions', questions }
  }

  const unfenced = /^```[a-zA-Z]*\n([\s\S]*?)\n```$/.exec(body)

  return { kind: 'prompt', text: (unfenced?.[1] ?? body).trim() }
}

/** The draft with the questions under it, an answer line after each. */
export function withQuestions(draft: string, questions: readonly string[]) {
  const base = draft.split(QUESTIONS_MARK)[0]?.trimEnd() ?? draft
  const asked = questions.map((q, i) => `${i + 1}. ${q}\n${ANSWER}`).join('\n')

  return `${base}\n\n${QUESTIONS_MARK} answer after each →, then press Master prompt again\n${asked}`
}

// Ring drawing ------------------------------------------------------------

const GREEN = '#2fa36b'
const AMBER = '#d99a1e'
const RED = '#e0484d'

function hexFor(percent: number) {
  return percent >= 80 ? RED : percent >= 50 ? AMBER : GREEN
}

function themeFor(percent: number) {
  return percent >= 80 ? 'error' : percent >= 50 ? 'warning' : 'success'
}

/** A ring as one glyph, for the terminal. */
export function ringGlyph(percent: number | undefined) {
  if (percent === undefined) return '○'
  if (percent < 12.5) return '○'
  if (percent < 37.5) return '◔'
  if (percent < 62.5) return '◑'
  if (percent < 87.5) return '◕'

  return '●'
}

/** A ring as an SVG donut, for the desktop app and other app surfaces. */
export function ringSvg(percent: number | undefined, size = 18) {
  const stroke = 3
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const p = Math.max(0, Math.min(100, percent ?? 0))
  const arc =
    percent === undefined
      ? ''
      : `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${hexFor(p)}" stroke-width="${stroke}" stroke-linecap="round" stroke-dasharray="${((p / 100) * c).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>`

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="#8888884d" stroke-width="${stroke}"/>${arc}</svg>`
}

function pct(percent: number | undefined) {
  return percent === undefined ? '–' : `${Math.round(percent)}%`
}

// Hooks --------------------------------------------------------------------

// Module-level: what one load of the mod holds outside $.state.
const config = { useConversation: true, model: 'opus' }
let ticker: { cancel: () => void } | undefined
let stop: AbortController | undefined

export async function refresh($: $) {
  const usage = await $.session.usage()
  await update($, gauges, () => toGauges(usage))
  const t = await $.clock.now()
  await update($, now, () => t)
}

export async function runMaster($: $) {
  const { text: draft } = await $.prompt.read()
  if (!draft.trim()) {
    $.ui.toast('Type a draft in the prompt box first, then press Master prompt.')
    return
  }

  stop = new AbortController()
  await update($, master, m => ({ ...m, isBusy: true }))

  try {
    const usage = await $.session.usage()
    const hasConversation = config.useConversation && usage.context.tokens !== undefined
    const timeoutMs = 180_000
    let result

    // The fork thinks as hard as the session does, so it takes the session's
    // own token limit: a fixed maxTokens below the thinking budget is a 400.
    try {
      result = hasConversation
        ? await $.model.complete(
            { timeoutMs, from: {}, prompt: masterAsk(draft, true) },
            { signal: stop.signal },
          )
        : undefined
    } catch {
      result = undefined // the engine refused the fork: rewrite the draft alone
    }

    // A fork that fails at the API also falls back to the draft alone.
    if (result && !result.isAnswered && result.reason === 'api-error') result = undefined

    result ??= await $.model.complete(
      { maxTokens: 2048, timeoutMs, model: config.model, prompt: masterAsk(draft, false) },
      { signal: stop.signal },
    )

    if (!result.isAnswered) {
      if (result.reason !== 'aborted') {
        const detail =
          result.reason === 'api-error'
            ? [result.status, result.error].filter(Boolean).join(' ')
            : ''
        $.ui.toast(
          `Master prompt failed (${result.reason}${detail ? `: ${detail}` : ''}). Your draft is unchanged.`,
        )
      }
      return
    }

    const reply = parseReply(result.text)
    const { text: current } = await $.prompt.read()
    if (current !== draft) {
      $.ui.toast('Your draft changed while rewriting, so it was kept as is.')
      return
    }

    const next =
      reply.kind === 'questions' ? withQuestions(draft, reply.questions) : reply.text
    const filled = await $.prompt.fill({ text: next, mode: 'replace' })
    if (!filled.isFilled) {
      $.ui.toast('Could not put the Master prompt in the box (a dialog is open?).')
      return
    }

    await update($, master, m => ({ ...m, original: draft }))
    $.ui.toast(
      reply.kind === 'questions'
        ? 'Answer the questions in the box, then press Master prompt again.'
        : 'Master prompt is in the box. Read it, then send (or Undo).',
    )
  } catch (error) {
    $.ui.toast(`Master prompt failed: ${String(error)}`)
  } finally {
    stop = undefined
    await update($, master, m => ({ ...m, isBusy: false }))
  }
}

export const register: Register = (on, options) => {
  config.useConversation = options.useConversation !== false
  config.model = typeof options.model === 'string' ? options.model : 'opus'

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await refresh($)

    // Redraw the cache countdown as minutes pass, with no model call.
    ticker?.cancel()
    ticker = $.clock.every(15_000, async () => {
      const t = await $.clock.now()
      await update($, now, () => t)
    })

    return result
  })

  on('session.measure', async ($, e, next) => {
    const t = await $.clock.now()
    await update($, gauges, () => toGauges(e))
    await update($, now, () => t)

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    await update($, master, m => ({ ...m, original: null }))

    return next(e)
  }).catch(($, e, next) => next(e)) // never hold a prompt back

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }

    const g = await read($, gauges)
    const at = (await read($, now)) || (await $.clock.now())
    const m = await read($, master)
    const left = cacheMinutesLeft(g.cacheExpiresAt, at)

    
    function onMaster() {
      if (m.isBusy) {
        stop?.abort()
        return
      }
      void runMaster($)
    }

    async function onUndo() {
      if (m.original === null) return
      await $.prompt.fill({ text: m.original, mode: 'replace' })
      await update($, master, x => ({ ...x, original: null }))
    }

    if (e.surface === 'terminal') {
      const { Box, Button, Text } = $.ui.resolve(e)
      const ring = (label: string, p: number | undefined) => (
        <Text>
          <Text color={p === undefined ? 'inactive' : themeFor(p)}>{ringGlyph(p)}</Text>
          <Text dimColor> {label} </Text>
          {pct(p)}
        </Text>
      )

      return (
        <Box gap={2} flexWrap="wrap" justifyContent="space-between" width="100%">
          <Box gap={2}>
            {ring('ctx', g.context)}
            {ring('5h', g.fiveHour)}
            {ring('7d', g.sevenDay)}
            <Text>
              <Text color={left === null ? 'inactive' : 'success'}>{left === null ? '❄' : '♨'}</Text>
              <Text dimColor> cache </Text>
              {left === null ? 'cold' : `warm ${left}m`}
            </Text>
          </Box>
          <Box gap={1}>
            {m.original !== null && !m.isBusy ? (
              <Button key="undo" label="Undo" hotkey="u" onPress={onUndo} />
            ) : null}
            <Button
              key="master"
              label={m.isBusy ? 'Rewriting… (cancel)' : 'Master prompt'}
              hotkey="m"
              variant="primary"
              onPress={onMaster}
            />
          </Box>
        </Box>
      )
    }

    {
      const { Box, Button, Svg, Text } = $.ui.resolve(e)
      const ring = (key: string, label: string, p: number | undefined) => (
        <Box key={key} gap="xs" alignItems="center">
          <Svg source={ringSvg(p)} alt={`${label} ${pct(p)}`} width={18} height={18} />
          <Text size="footnote" dimColor>
            {label}
          </Text>
          <Text size="footnote" tabular>
            {pct(p)}
          </Text>
        </Box>
      )

      return (
        <Box gap="md" alignItems="center" justifyContent="space-between" flexWrap="wrap">
          <Box gap="md" alignItems="center" flexWrap="wrap">
            {ring('ctx', 'Context', g.context)}
            {ring('5h', '5-hour', g.fiveHour)}
            {ring('7d', '7-day', g.sevenDay)}
            <Text size="footnote">
              <Text color={left === null ? 'inactive' : 'success'}>●</Text>{' '}
              {left === null ? 'Cache cold' : `Cache warm · ${left}m left`}
            </Text>
          </Box>
          <Box gap="sm" alignItems="center">
            {m.original !== null && !m.isBusy ? (
              <Button key="undo" label="Undo" onPress={onUndo} />
            ) : null}
            <Button
              key="master"
              label={m.isBusy ? 'Rewriting… (cancel)' : 'Master prompt'}
              variant="primary"
              onPress={onMaster}
            />
          </Box>
        </Box>
      )
    }
  })
}
