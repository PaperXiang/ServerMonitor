import type { TpsConfig } from './types.js'

function parseMatchedValue(match: RegExpMatchArray | null, captureGroup = 1): number | null {
  const rawValue = match?.[captureGroup]?.replace('*', '').trim()
  const parsedValue = rawValue ? Number.parseFloat(rawValue) : Number.NaN

  return Number.isFinite(parsedValue) && parsedValue >= 0 ? parsedValue : null
}

export function parseTpsResponse(response: string, config: TpsConfig): number | null {
  const cleanResponse = response.replace(/§[0-9A-FK-OR]/gi, '').trim()

  if (config.parser === 'regex') {
    if (!config.regex) {
      return null
    }

    return parseMatchedValue(cleanResponse.match(new RegExp(config.regex, 'i')), config.captureGroup)
  }

  if (config.parser === 'spark') {
    const sparkMatch = cleanResponse.match(
      /(?:TPS|ticks per second)(?:\s+from[^:]*)?:\s*\*?([0-9]+(?:\.[0-9]+)?)/i,
    )
    return parseMatchedValue(sparkMatch)
  }

  const bukkitMatch = cleanResponse.match(
    /TPS(?:\s+from\s+last[^:]*)?:\s*\*?([0-9]+(?:\.[0-9]+)?)/i,
  )
  return parseMatchedValue(bukkitMatch)
}
