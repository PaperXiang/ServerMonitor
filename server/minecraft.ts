import { execFile } from 'node:child_process'
import { createConnection } from 'node:net'
import { promisify } from 'node:util'
import { status } from 'minecraft-server-util'
import { Rcon } from 'rcon-client'
import { parseTpsResponse } from './tps-parser.js'
import type { MonitorResult, PlayerSample, ServerConfig } from './types.js'

const executeFile = promisify(execFile)

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message.slice(0, 500)
  }

  return String(error).slice(0, 500)
}

interface RconMetrics {
  tps: number | null
  playersOnline: number | null
  playersMax: number | null
  playerSample: PlayerSample[]
  rconAvailable: boolean
  rconError: string | null
}

class PersistentRconConnection {
  private client: Rcon | null = null
  private connectionPromise: Promise<Rcon> | null = null
  private closing = false

  public constructor(private readonly server: ServerConfig) {}

  public async getClient(): Promise<Rcon> {
    if (this.client) {
      return this.client
    }

    if (this.connectionPromise) {
      return this.connectionPromise
    }

    this.closing = false
    this.connectionPromise = this.connect()

    try {
      return await this.connectionPromise
    } finally {
      this.connectionPromise = null
    }
  }

  public async invalidate(expectedClient: Rcon): Promise<void> {
    if (this.client !== expectedClient) {
      return
    }

    this.client = null
    await expectedClient.end().catch(() => undefined)
  }

  public async close(): Promise<void> {
    this.closing = true

    const activeClient = this.client
    this.client = null

    if (activeClient) {
      await activeClient.end().catch(() => undefined)
    }
  }

  private async connect(): Promise<Rcon> {
    const connectedClient = await Rcon.connect({
      host: this.server.rcon.host ?? this.server.host,
      port: this.server.rcon.port,
      password: this.server.rcon.password,
      timeout: this.server.rcon.timeoutMs,
    })

    if (this.closing) {
      await connectedClient.end().catch(() => undefined)
      throw new Error('RCON connection closed during application shutdown')
    }

    connectedClient.socket?.setKeepAlive(true, 30_000)
    connectedClient.on('end', () => this.clearClient(connectedClient))
    connectedClient.on('error', () => this.clearClient(connectedClient))
    this.client = connectedClient

    return connectedClient
  }

  private clearClient(expectedClient: Rcon): void {
    if (this.client === expectedClient) {
      this.client = null
    }
  }
}

const rconConnections = new Map<string, PersistentRconConnection>()

function getRconConnection(server: ServerConfig): PersistentRconConnection {
  const existingConnection = rconConnections.get(server.id)

  if (existingConnection) {
    return existingConnection
  }

  const newConnection = new PersistentRconConnection(server)
  rconConnections.set(server.id, newConnection)
  return newConnection
}

export async function closeRconConnections(): Promise<void> {
  const activeConnections = [...rconConnections.values()]
  rconConnections.clear()
  await Promise.allSettled(activeConnections.map((connection) => connection.close()))
}

function parsePlayerList(response: string): {
  playersOnline: number | null
  playersMax: number | null
  playerSample: PlayerSample[]
} {
  const cleanResponse = response.replace(/§[0-9A-FK-OR]/gi, '').trim()
  const listMatch = cleanResponse.match(
    /There are\s+(\d+)\s+of a max of\s+(\d+)\s+players online:\s*(.*)$/i,
  )

  if (!listMatch) {
    return { playersOnline: null, playersMax: null, playerSample: [] }
  }

  const playerNames = (listMatch[3] ?? '')
    .split(',')
    .map((playerName) => playerName.trim())
    .filter(Boolean)

  return {
    playersOnline: Number.parseInt(listMatch[1] ?? '', 10),
    playersMax: Number.parseInt(listMatch[2] ?? '', 10),
    playerSample: playerNames.map((playerName) => ({ id: playerName, name: playerName })),
  }
}

async function measureTcpLatency(server: ServerConfig): Promise<number | null> {
  return new Promise((resolve) => {
    const startedAt = performance.now()
    const socket = createConnection({ host: server.host, port: server.port })
    let settled = false

    const finish = (latencyMs: number | null): void => {
      if (settled) {
        return
      }

      settled = true
      socket.destroy()
      resolve(latencyMs)
    }

    socket.setTimeout(server.statusTimeoutMs)
    socket.once('connect', () => finish(Math.round(performance.now() - startedAt)))
    socket.once('timeout', () => finish(null))
    socket.once('error', () => finish(null))
  })
}

async function measureIcmpLatency(server: ServerConfig): Promise<number | null> {
  const timeoutMs = Math.max(server.statusTimeoutMs, 1_000)
  const isWindows = process.platform === 'win32'
  const pingArguments = isWindows
    ? ['-n', '1', '-w', String(timeoutMs), server.host]
    : ['-c', '1', '-W', String(Math.ceil(timeoutMs / 1_000)), server.host]

  try {
    const { stdout } = await executeFile('ping', pingArguments, {
      timeout: timeoutMs + 1_000,
      windowsHide: true,
      encoding: 'utf8',
    })
    const latencyMatch = stdout.match(/[=<]\s*([0-9]+(?:\.[0-9]+)?)\s*ms/i)
    const latencyMs = latencyMatch?.[1] ? Number.parseFloat(latencyMatch[1]) : Number.NaN

    return Number.isFinite(latencyMs) ? Math.max(1, Math.round(latencyMs)) : null
  } catch {
    return null
  }
}

async function queryRconMetrics(server: ServerConfig): Promise<RconMetrics> {
  const persistentConnection = getRconConnection(server)

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let rconClient: Rcon | null = null

    try {
      rconClient = await persistentConnection.getClient()

      // Some Forge RCON implementations become unreliable when commands share a connection concurrently.
      const tpsResponse = await rconClient.send(server.tps.command)
      const playerListResponse = await rconClient.send('list')
      const tps = parseTpsResponse(tpsResponse, server.tps)
      const playerList = parsePlayerList(playerListResponse)

      return {
        tps,
        ...playerList,
        rconAvailable: true,
        rconError: tps === null ? 'TPS command returned an unrecognized response' : null,
      }
    } catch (error) {
      if (rconClient) {
        await persistentConnection.invalidate(rconClient)
      }

      if (attempt === 2) {
        return {
          tps: null,
          playersOnline: null,
          playersMax: null,
          playerSample: [],
          rconAvailable: false,
          rconError: getErrorMessage(error),
        }
      }
    }
  }

  return {
    tps: null,
    playersOnline: null,
    playersMax: null,
    playerSample: [],
    rconAvailable: false,
    rconError: 'RCON query failed',
  }
}

export async function queryMinecraftServer(server: ServerConfig): Promise<MonitorResult> {
  const checkedAt = new Date()
  const rconPromise = queryRconMetrics(server)

  try {
    const statusResponse = await status(server.host, server.port, {
      timeout: server.statusTimeoutMs,
      enableSRV: true,
    })
    const rconResult = await rconPromise

    return {
      serverId: server.id,
      checkedAt,
      online: true,
      latencyMs: Math.round(statusResponse.roundTripLatency),
      playersOnline: statusResponse.players.online,
      playersMax: statusResponse.players.max,
      playerSample: statusResponse.players.sample ?? [],
      tps: rconResult.tps,
      motd: statusResponse.motd.clean,
      version: statusResponse.version.name,
      iconData: statusResponse.favicon,
      rconAvailable: rconResult.rconAvailable,
      rconError: rconResult.rconError,
      errorMessage: null,
    }
  } catch (error) {
    const [rconResult, tcpLatencyMs, icmpLatencyMs] = await Promise.all([
      rconPromise,
      measureTcpLatency(server),
      measureIcmpLatency(server),
    ])
    const online = rconResult.rconAvailable || tcpLatencyMs !== null

    return {
      serverId: server.id,
      checkedAt,
      online,
      latencyMs: icmpLatencyMs,
      playersOnline: rconResult.playersOnline,
      playersMax: rconResult.playersMax,
      playerSample: rconResult.playerSample,
      tps: rconResult.tps,
      motd: null,
      version: null,
      iconData: null,
      rconAvailable: rconResult.rconAvailable,
      rconError: rconResult.rconError,
      errorMessage: online ? null : getErrorMessage(error),
    }
  }
}
