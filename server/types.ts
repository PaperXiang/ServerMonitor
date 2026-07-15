export type TpsParserMode = 'bukkit' | 'spark' | 'regex'

export interface RconConfig {
  host?: string
  port: number
  password: string
  timeoutMs: number
}

export interface TpsConfig {
  command: string
  parser: TpsParserMode
  regex?: string
  captureGroup: number
}

export interface ServerConfig {
  id: string
  name: string
  host: string
  port: number
  displayAddress: string
  description: string
  category: string
  accent: string
  statusTimeoutMs: number
  rcon: RconConfig
  tps: TpsConfig
}

export interface PlayerSample {
  id: string
  name: string
}

export interface MonitorResult {
  serverId: string
  checkedAt: Date
  online: boolean
  latencyMs: number | null
  playersOnline: number | null
  playersMax: number | null
  playerSample: PlayerSample[]
  tps: number | null
  motd: string | null
  version: string | null
  iconData: string | null
  rconAvailable: boolean
  rconError: string | null
  errorMessage: string | null
}

export type HistoryRange = '24h' | '7d' | '30d'

export interface RangeSettings {
  hours: number
  bucketSeconds: number
}
