import { atom, read, update } from 'claude-code'
import type {
  EngineInterface,
  Register,
  SessionContextBreakdown,
  SessionContextUsage,
  SessionCost,
  SessionPromptCache,
  SessionRateLimit,
} from 'claude-code'

import type { Gauges, Master, Tapped } from '../types'

// What the bar draws. Kept in $.state so a redraw follows every write.
const gauges = atom({ plugin: 'modbar', key: 'gauges' } as const, {} as Gauges)
const now = atom({ plugin: 'modbar', key: 'now' } as const, 0)
// Which ring's details a tap opened on the phone app, which has no hover.
const tapped = atom({ plugin: 'modbar', key: 'tapped' } as const, null as Tapped)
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
  cost?: SessionCost
}): Gauges {
  const limit = (kind: string) => figures.rateLimits.find(r => r.kind === kind)
  const resets = (kind: string) => {
    const at = limit(kind)?.resetsAt
    const ms = at === undefined ? NaN : Date.parse(at)
    return Number.isFinite(ms) ? ms : undefined
  }
  const cache = figures.promptCache

  return {
    context: figures.context.percent,
    contextTokens: figures.context.tokens,
    contextWindow: figures.context.window,
    fiveHour: limit('five_hour')?.percentUsed,
    sevenDay: limit('seven_day')?.percentUsed,
    fiveHourResetsAt: resets('five_hour'),
    sevenDayResetsAt: resets('seven_day'),
    costUsd: figures.cost?.usd,
    cacheExpiresAt: cache?.isWarm ? cache.expiresAt : undefined,
    ...fromBreakdown(figures.context.breakdown),
  }
}

/** The biggest parts of a /context breakdown: the top four, the rest summed. */
export function fromBreakdown(b: SessionContextBreakdown | undefined): Pick<Gauges, 'contextTop' | 'autoCompactAt'> {
  if (!b) return {}
  const used = b.categories
    .filter(c => c.kind === 'used' && c.tokens > 0)
    .sort((x, y) => y.tokens - x.tokens)
  const top = used.slice(0, 4).map(c => ({ name: c.name, tokens: c.tokens }))
  const rest = used.slice(4).reduce((sum, c) => sum + c.tokens, 0)
  if (rest > 0) top.push({ name: 'Other', tokens: rest })

  return { contextTop: top, autoCompactAt: b.autoCompactThreshold }
}

/**
 * The context broken down by type. `summary` estimates locally, as /context
 * does: no API call and nothing added to the conversation.
 */
async function breakdownFor($: $) {
  try {
    const usage = await $.session.usage({ breakdown: 'summary' })
    return fromBreakdown(usage.context.breakdown)
  } catch {
    return {}
  }
}

/** Minutes of warm cache left, or null when cold. */
export function cacheMinutesLeft(expiresAt: number | undefined, at: number) {
  if (expiresAt === undefined || expiresAt <= at) {
    return null
  }

  return Math.ceil((expiresAt - at) / 60_000)
}

/**
 * The instructions for one press: rewrite the rough draft as a short, plain
 * prompt. One press, one answer: no questions round.
 */
export function masterAsk(draft: string, withConversation: boolean) {
  return [
    'Rewrite my rough request below as a short, clear prompt that I will send you next. Do not do the work and do not call any tool.',
    withConversation
      ? 'Use what this conversation already settled.'
      : 'Do not invent facts, file names or numbers I did not give.',
    '',
    'Rules:',
    '- Plain, everyday words. Short sentences.',
    '- Start with one sentence that says what to do.',
    '- Only if there are several separate tasks or specifics, follow with a short "- " list, one line each.',
    '- Say each thing once. Keep my names, paths and numbers exactly.',
    '- No headings, no labels, no extra requirements, no filler. Shorter than my request when possible.',
    '- Reply with the prompt only.',
    '',
    '<request>',
    draft,
    '</request>',
  ].join('\n')
}

/** The prompt from the model's reply, without the wrappers a model sometimes adds. */
export function parseReply(text: string) {
  let out = text.trim()
  const fence = /^```[a-zA-Z]*\n([\s\S]*?)\n```$/.exec(out)
  if (fence?.[1] !== undefined) out = fence[1].trim()

  return out.replace(/^PROMPT:?[ \t]*\n?/i, '').trim()
}

// Warnings -----------------------------------------------------------------
// Plain checks on figures the engine already measured: no model call, and
// nothing is added to the conversation. A warning holds the prompt back once;
// Enter again on the same text sends it.

/** Usage limit (5-hour or 7-day) at which a big prompt gets a warning. */
export const LIMIT_WARN_PERCENT = 90
/** A prompt this long (characters, about 400 tokens) counts as big. */
export const BIG_PROMPT_CHARS = 1500
/** A prompt with this many list lines (several tasks) counts as big. */
export const BIG_PROMPT_LIST_LINES = 3
/** Context size (tokens) from which continuing gets a handoff warning. */
export const CONTEXT_WARN_TOKENS = 300_000
/** After a handoff warning is passed, warn again this many tokens later. */
export const CONTEXT_WARN_STEP = 100_000
/** After a limit warning is passed, warn again this many points later. */
export const LIMIT_WARN_STEP = 5
/** How long "Enter again to send anyway" stays valid. */
const CONFIRM_MS = 5 * 60_000

/** Whether a prompt is big enough to start a long task. */
export function isBigPrompt(text: string, attachments = 0) {
  if (attachments > 0) return true
  if (text.length >= BIG_PROMPT_CHARS) return true
  const listLines = text.split('\n').filter(l => /^\s*(?:[-*•]|\d+[.)])\s+\S/.test(l)).length

  return listLines >= BIG_PROMPT_LIST_LINES
}

/** The fuller of the two usage limits, with its name, or null when unknown. */
export function topLimit(g: Gauges) {
  const five = g.fiveHour ?? -1
  const seven = g.sevenDay ?? -1
  if (five < 0 && seven < 0) return null

  return five >= seven
    ? { name: '5-hour', percent: five }
    : { name: '7-day', percent: seven }
}

/** Tokens as a short figure: 312k. */
export function kTokens(tokens: number) {
  return `${Math.round(tokens / 1000)}k`
}

/** What was already warned about and passed, so the same warning does not nag. */
type Passed = { limitAt: number | null; contextAt: number | null }

/** The warnings for one prompt, empty when none applies. */
export function warningsFor(
  g: Gauges,
  prompt: { text: string; attachments?: number },
  passed: Passed = { limitAt: null, contextAt: null },
) {
  const out: { kind: 'limit' | 'context'; level: number; text: string }[] = []

  const top = topLimit(g)
  if (
    top &&
    top.percent >= LIMIT_WARN_PERCENT &&
    (passed.limitAt === null || top.percent >= passed.limitAt + LIMIT_WARN_STEP || top.percent < passed.limitAt) &&
    isBigPrompt(prompt.text, prompt.attachments)
  ) {
    out.push({
      kind: 'limit',
      level: top.percent,
      text: `Your ${top.name} limit is at ${Math.round(top.percent)}% and this is a big prompt: the limit may run out before Claude finishes.`,
    })
  }

  const tokens = g.contextTokens
  if (
    tokens !== undefined &&
    tokens >= CONTEXT_WARN_TOKENS &&
    (passed.contextAt === null || tokens >= passed.contextAt + CONTEXT_WARN_STEP || tokens < passed.contextAt)
  ) {
    out.push({
      kind: 'context',
      level: tokens,
      text: `Context is at ${kTokens(tokens)} tokens. Ask Claude to write a handoff file (HANDOFF.md) and continue in a new session.`,
    })
  }

  return out
}

// Hover details -------------------------------------------------------------
// What a ring shows while the pointer rests on it. Only figures the engine
// already has: no model call, nothing added to the conversation.

/** Time until `ms` as a short figure: 45m, 2h 14m, 3d 5h. */
export function timeLeft(ms: number) {
  const mins = Math.max(0, Math.ceil(ms / 60_000))
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ${mins % 60}m`

  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

/** A clock time in the person's own time zone: 3:40 PM, or Tue 3:40 PM. */
function clockTime(ms: number, withDay: boolean) {
  try {
    return new Date(ms).toLocaleString(undefined, {
      ...(withDay ? { weekday: 'short' } : {}),
      hour: 'numeric',
      minute: '2-digit',
    })
  } catch {
    return null
  }
}

/** The context ring's details, one line each. */
export function contextDetails(g: Gauges) {
  if (g.contextTokens === undefined) {
    return ['Context: no reading yet. It shows after Claude first answers.']
  }
  const lines = [
    g.contextWindow
      ? `Context: ${kTokens(g.contextTokens)} of ${kTokens(g.contextWindow)} tokens used (${pct(g.context)}), ${kTokens(Math.max(0, g.contextWindow - g.contextTokens))} left`
      : `Context: ${kTokens(g.contextTokens)} tokens used (${pct(g.context)})`,
  ]
  if (g.contextTop?.length) {
    lines.push(`Biggest parts (estimate): ${g.contextTop.map(c => `${c.name} ${kTokens(c.tokens)}`).join(' · ')}`)
  }
  if (g.autoCompactAt) lines.push(`Auto-compacts at about ${kTokens(g.autoCompactAt)}`)

  return lines
}

/** A usage-limit ring's details, one line each. */
export function limitDetails(name: '5-hour' | '7-day', g: Gauges, at: number) {
  const percent = name === '5-hour' ? g.fiveHour : g.sevenDay
  const resetsAt = name === '5-hour' ? g.fiveHourResetsAt : g.sevenDayResetsAt
  if (percent === undefined) {
    return [`${name} limit: no reading yet (only shown on a Claude subscription, after the first answer).`]
  }
  const lines = [`${name} limit: ${pct(percent)} used, ${pct(Math.max(0, 100 - Math.round(percent)))} left`]
  if (resetsAt !== undefined) {
    const time = clockTime(resetsAt, name === '7-day')
    lines.push(`Resets in ${timeLeft(resetsAt - at)}${time ? ` (${time})` : ''}`)
  }
  if (g.costUsd !== undefined) {
    lines.push(`This session so far: $${g.costUsd.toFixed(2)} at API prices`)
  }
  lines.push('Shared by all your Claude use. Claude Code gets no split by session or tool.')

  return lines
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
const config = { masterPrompt: false, useConversation: true, model: 'opus', warnings: true }
const passed: Passed = { limitAt: null, contextAt: null }
let held: { text: string; at: number; warnings: ReturnType<typeof warningsFor> } | null = null
let ticker: { cancel: () => void } | undefined
let stop: AbortController | undefined

export async function refresh($: $) {
  const usage = await $.session.usage()
  const parts = await breakdownFor($)
  await update($, gauges, () => ({ ...toGauges(usage), ...parts }))
  const t = await $.clock.now()
  await update($, now, () => t)
}

export async function runMaster($: $) {
  if (!config.masterPrompt) return // off: never call the model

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

    const next = parseReply(result.text)
    if (!next) {
      $.ui.toast('Master prompt came back empty. Your draft is unchanged.')
      return
    }
    const { text: current } = await $.prompt.read()
    if (current !== draft) {
      $.ui.toast('Your draft changed while rewriting, so it was kept as is.')
      return
    }

    const filled = await $.prompt.fill({ text: next, mode: 'replace' })
    if (!filled.isFilled) {
      $.ui.toast('Could not put the Master prompt in the box (a dialog is open?).')
      return
    }

    await update($, master, m => ({ ...m, original: draft }))
    $.ui.toast('Master prompt is in the box. Read it, then send (or Undo).')
  } catch (error) {
    $.ui.toast(`Master prompt failed: ${String(error)}`)
  } finally {
    stop = undefined
    await update($, master, m => ({ ...m, isBusy: false }))
  }
}

export const register: Register = (on, options) => {
  config.masterPrompt = options.masterPrompt === true
  config.useConversation = options.useConversation !== false
  config.model = typeof options.model === 'string' ? options.model : 'opus'
  config.warnings = options.warnings !== false

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    passed.limitAt = null
    passed.contextAt = null
    held = null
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
    const prev = await read($, gauges)
    // The breakdown is redone only when the context moved.
    const parts = e.changed.includes('context')
      ? await breakdownFor($)
      : { contextTop: prev.contextTop, autoCompactAt: prev.autoCompactAt }
    await update($, gauges, () => ({ ...toGauges(e), ...parts }))
    await update($, now, () => t)

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    await update($, master, m => ({ ...m, original: null }))
    await update($, tapped, () => null) // sending a prompt closes tapped details

    // Only the person's own prompts, typed here or from their phone.
    const isOwn = e.origin.kind === 'composer' || e.origin.kind === 'bridge'
    if (!config.warnings || !isOwn) return next(e)

    const t = await $.clock.now()

    // Enter again on a held prompt: send it, and remember what was passed.
    if (held && held.text === e.text && t - held.at <= CONFIRM_MS) {
      for (const w of held.warnings) {
        if (w.kind === 'limit') passed.limitAt = w.level
        else passed.contextAt = w.level
      }
      held = null
      return next(e)
    }
    held = null

    const warnings = warningsFor(
      await read($, gauges),
      { text: e.text, attachments: e.attachments?.length ?? 0 },
      passed,
    )
    if (warnings.length === 0) return next(e)

    held = { text: e.text, at: t, warnings }
    const text = e.text
    // Put the draft back once the engine has cleared the box.
    $.clock.after(50, () => {
      void $.prompt.fill({ text, mode: 'replace' })
    })

    return {
      drop: `ModBar: ${warnings.map(w => w.text).join(' ')} Press Enter again to send anyway.`,
    }
  }).catch(($, e, next) => next(e)) // never hold a prompt back

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }

    const g = await read($, gauges)
    const at = (await read($, now)) || (await $.clock.now())
    const m = await read($, master)
    const left = cacheMinutesLeft(g.cacheExpiresAt, at)
    const handoff =
      config.warnings && g.contextTokens !== undefined && g.contextTokens >= CONTEXT_WARN_TOKENS
        ? `${kTokens(g.contextTokens)}: write a handoff`
        : null

    // Hover details: hidden until the pointer rests on the ring that shares
    // their scope. The surface does it alone; no hook runs on hover.
    // The phone app has no pointer: there a tap on a ring's name opens its
    // details instead (MOBILE below), so no hidden hover rows are drawn.
    const isMobile = e.surface === 'mobile'
    const open = await read($, tapped)
    const details = [
      { scope: 'modbar-ctx', lines: contextDetails(g) },
      { scope: 'modbar-5h', lines: limitDetails('5-hour', g, at) },
      { scope: 'modbar-7d', lines: limitDetails('7-day', g, at) },
    ]
    const hoverDetails = isMobile ? [] : details
    const tappedLines = isMobile ? details.find(d => d.scope === `modbar-${open}`)?.lines : undefined

    /** Tap a ring: open its details, or close them when already open. */
    async function onTap(ring: NonNullable<Tapped>) {
      await update($, tapped, x => (x === ring ? null : ring))
    }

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
      const ring = (scope: string, label: string, p: number | undefined) => (
        <Box hover={{ scope }}>
          <Text>
            <Text color={p === undefined ? 'inactive' : themeFor(p)}>{ringGlyph(p)}</Text>
            <Text dimColor> {label} </Text>
            {pct(p)}
          </Text>
        </Box>
      )

      return (
        <Box flexDirection="column" width="100%">
        <Box gap={2} flexWrap="wrap" justifyContent="space-between" width="100%">
          <Box gap={2}>
            {ring('modbar-ctx', 'ctx', g.context)}
            {ring('modbar-5h', '5h', g.fiveHour)}
            {ring('modbar-7d', '7d', g.sevenDay)}
            <Text>
              <Text color={left === null ? 'inactive' : 'success'}>{left === null ? '❄' : '♨'}</Text>
              <Text dimColor> cache </Text>
              {left === null ? 'cold' : `warm ${left}m`}
            </Text>
            {handoff ? (
              <Text key="handoff" color="warning">
                ⚠ {handoff}
              </Text>
            ) : null}
          </Box>
          <Box gap={1}>
            {config.masterPrompt && m.original !== null && !m.isBusy ? (
              <Button key="undo" label="Undo" hotkey="u" onPress={onUndo} />
            ) : null}
            {config.masterPrompt ? (
              <Button
                key="master"
                label={m.isBusy ? 'Rewriting… (cancel)' : 'Master prompt'}
                hotkey="m"
                variant="primary"
                onPress={onMaster}
              />
            ) : null}
          </Box>
        </Box>
        {hoverDetails.map(d => (
          <Box key={d.scope} flexDirection="column" display="none" hover={{ scope: d.scope, display: 'flex' }}>
            {d.lines.map(line => (
              <Text dimColor>{line}</Text>
            ))}
          </Box>
        ))}
        </Box>
      )
    }

    {
      const { Box, Button, Svg, Text } = $.ui.resolve(e)
      const ring = (key: NonNullable<Tapped>, label: string, p: number | undefined) => (
        <Box key={key} gap="xs" alignItems="center" hover={{ scope: `modbar-${key}` }}>
          <Svg source={ringSvg(p)} alt={`${label} ${pct(p)}`} width={18} height={18} />
          {isMobile ? (
            // MOBILE: the name is a plain button; a tap opens or closes details.
            <Button key={`tap-${key}`} label={label} plain dimColor onPress={() => onTap(key)} />
          ) : (
            <Text size="footnote" dimColor>
              {label}
            </Text>
          )}
          <Text size="footnote" tabular>
            {pct(p)}
          </Text>
        </Box>
      )

      return (
        <Box flexDirection="column" gap="xs">
        <Box gap="md" alignItems="center" justifyContent="space-between" flexWrap="wrap">
          <Box gap="md" alignItems="center" flexWrap="wrap">
            {ring('ctx', 'Context', g.context)}
            {ring('5h', '5-hour', g.fiveHour)}
            {ring('7d', '7-day', g.sevenDay)}
            <Text size="footnote">
              <Text color={left === null ? 'inactive' : 'success'}>●</Text>{' '}
              {left === null ? 'Cache cold' : `Cache warm · ${left}m left`}
            </Text>
            {handoff ? (
              <Text key="handoff" size="footnote" color="warning">
                ⚠ {handoff}
              </Text>
            ) : null}
          </Box>
          <Box gap="sm" alignItems="center">
            {config.masterPrompt && m.original !== null && !m.isBusy ? (
              <Button key="undo" label="Undo" onPress={onUndo} />
            ) : null}
            {config.masterPrompt ? (
              <Button
                key="master"
                label={m.isBusy ? 'Rewriting… (cancel)' : 'Master prompt'}
                variant="primary"
                onPress={onMaster}
              />
            ) : null}
          </Box>
        </Box>
        {hoverDetails.map(d => (
          <Box key={`${d.scope}-details`} flexDirection="column" display="none" hover={{ scope: d.scope, display: 'flex' }}>
            {d.lines.map(line => (
              <Text size="footnote" dimColor>
                {line}
              </Text>
            ))}
          </Box>
        ))}
        {tappedLines ? (
          <Box key="tapped-details" flexDirection="column" gap="xs">
            {tappedLines.map(line => (
              <Text size="footnote" dimColor>
                {line}
              </Text>
            ))}
            <Button key="tap-hide" label="Hide" plain dimColor onPress={() => update($, tapped, () => null)} />
          </Box>
        ) : null}
        </Box>
      )
    }
  })
}
