import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { ServerConfig } from './types.js'

const tpsSchema = z.object({
  command: z.string().min(1).default('tps'),
  parser: z.enum(['bukkit', 'spark', 'regex']).default('bukkit'),
  regex: z.string().min(1).optional(),
  captureGroup: z.coerce.number().int().min(0).default(1),
})

const rconSchema = z.object({
  host: z.string().min(1).optional(),
  port: z.coerce.number().int().min(1).max(65535).default(25575),
  password: z.string().min(1, 'RCON password must not be empty'),
  timeoutMs: z.coerce.number().int().min(500).max(30_000).default(5_000),
})

const serverSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/),
  name: z.string().min(1).max(80),
  host: z.string().min(1),
  port: z.coerce.number().int().min(1).max(65535).default(25565),
  displayAddress: z.string().min(1).optional(),
  description: z.string().max(240).default('Minecraft Java Edition Server'),
  category: z.string().max(60).default('Minecraft Network'),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#45d483'),
  statusTimeoutMs: z.coerce.number().int().min(500).max(30_000).default(5_000),
  rcon: rconSchema,
  tps: tpsSchema.default({ command: 'tps', parser: 'bukkit', captureGroup: 1 }),
})

const serversSchema = z.array(serverSchema).min(1)

function createSingleServerFromEnvironment(): unknown[] | null {
  const host = process.env.MC_SERVER_HOST
  const password = process.env.MC_RCON_PASSWORD

  if (!host && !password) {
    return null
  }

  if (!host || !password) {
    throw new Error('MC_SERVER_HOST and MC_RCON_PASSWORD must be configured together')
  }

  return [
    {
      id: process.env.MC_SERVER_ID ?? 'main-server',
      name: process.env.MC_SERVER_NAME ?? 'Survival Server',
      host,
      port: process.env.MC_SERVER_PORT ?? 25565,
      displayAddress: process.env.MC_SERVER_DISPLAY_ADDRESS,
      description: process.env.MC_SERVER_DESCRIPTION,
      category: process.env.MC_SERVER_CATEGORY,
      accent: process.env.MC_SERVER_ACCENT,
      statusTimeoutMs: process.env.MC_STATUS_TIMEOUT_MS,
      rcon: {
        host: process.env.MC_RCON_HOST,
        port: process.env.MC_RCON_PORT ?? 25575,
        password,
        timeoutMs: process.env.MC_RCON_TIMEOUT_MS,
      },
      tps: {
        command: process.env.MC_TPS_COMMAND ?? 'tps',
        parser: process.env.MC_TPS_PARSER ?? 'bukkit',
        regex: process.env.MC_TPS_REGEX,
        captureGroup: process.env.MC_TPS_CAPTURE_GROUP ?? 1,
      },
    },
  ]
}

function normalizeServerConfig(server: z.infer<typeof serverSchema>): ServerConfig {
  return {
    ...server,
    displayAddress: server.displayAddress ?? `${server.host}:${server.port}`,
  }
}

export async function loadServerConfigs(): Promise<ServerConfig[]> {
  let rawServers: unknown

  if (process.env.SERVERS_JSON) {
    rawServers = JSON.parse(process.env.SERVERS_JSON)
  } else {
    const configPath = path.resolve(process.env.SERVERS_CONFIG_PATH ?? 'config/servers.json')

    if (existsSync(configPath)) {
      rawServers = JSON.parse(await readFile(configPath, 'utf8'))
    } else {
      rawServers = createSingleServerFromEnvironment()
    }
  }

  if (!rawServers) {
    throw new Error(
      'No server configuration found. Copy config/servers.example.json to config/servers.json or configure MC_SERVER_HOST and MC_RCON_PASSWORD.',
    )
  }

  const parsedServers = serversSchema.parse(rawServers)
  const uniqueIds = new Set(parsedServers.map((server) => server.id))

  if (uniqueIds.size !== parsedServers.length) {
    throw new Error('Each monitored server must have a unique id')
  }

  return parsedServers.map(normalizeServerConfig)
}
