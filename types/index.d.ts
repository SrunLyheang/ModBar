/** The figures the bar draws, as the engine last measured them. */
export type Gauges = {
  /** Context window fill, 0–100; absent before the first response. */
  context?: number
  /** Context size in tokens; absent before the first response. */
  contextTokens?: number
  /** 5-hour usage limit used, 0–100; absent off a subscription. */
  fiveHour?: number
  /** 7-day usage limit used, 0–100; absent off a subscription. */
  sevenDay?: number
  /** When the prompt cache expires, in ms since the epoch; absent when cold. */
  cacheExpiresAt?: number
}

/** The Master prompt button's state. */
export type Master = {
  /** A rewrite is running. */
  isBusy: boolean
  /** The draft before the last rewrite, for Undo; null when there is none. */
  original: string | null
}

declare module 'claude-code' {
  interface PluginState {
    modbar: { gauges: Gauges; now: number; master: Master }
  }
}
