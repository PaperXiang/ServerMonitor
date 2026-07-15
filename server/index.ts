import { existsSync } from 'node:fs'
import path from 'node:path'
import cors from 'cors'
import express from 'express'
import { loadServerConfigs } from './config.js'
import { MonitorDatabase } from './database.js'
import { closeRconConnections } from './minecraft.js'
import { MonitorService } from './monitor.js'
import type { HistoryRange } from './types.js'

const validRanges = new Set<HistoryRange>(['24h', '7d', '30d'])

function getHistoryRange(value: unknown): HistoryRange {
  return typeof value === 'string' && validRanges.has(value as HistoryRange)
    ? (value as HistoryRange)
    : '24h'
}

async function startApplication(): Promise<void> {
  const port = Number.parseInt(process.env.PORT ?? '3001', 10)
  const pollIntervalMs = Number.parseInt(process.env.POLL_INTERVAL_MS ?? '30000', 10)
  const retentionDays = Number.parseInt(process.env.RETENTION_DAYS ?? '30', 10)
  const databaseUrl = process.env.DATABASE_URL

  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required')
  }

  const servers = await loadServerConfigs()
  const database = new MonitorDatabase(databaseUrl)
  await database.initialize()
  await database.syncServers(servers)

  const monitorService = new MonitorService(
    servers,
    database,
    Math.max(pollIntervalMs, 5_000),
    Math.max(retentionDays, 1),
  )
  monitorService.start()
  await monitorService.cleanExpiredData()
  const cleanupTimer = setInterval(() => {
    void monitorService.cleanExpiredData().catch((error: unknown) => {
      console.error('[database] Retention cleanup failed:', error)
    })
  }, 24 * 60 * 60 * 1_000)

  const app = express()
  app.disable('x-powered-by')
  app.use(express.json({ limit: '32kb' }))

  if (process.env.CORS_ORIGIN) {
    app.use(cors({ origin: process.env.CORS_ORIGIN.split(',').map((origin) => origin.trim()) }))
  }

  app.get('/api/health', async (_request, response) => {
    try {
      await database.checkHealth()
      response.json({ status: 'ok', checkedAt: new Date().toISOString() })
    } catch {
      response.status(503).json({ status: 'unavailable', checkedAt: new Date().toISOString() })
    }
  })

  app.get('/api/servers', async (_request, response, next) => {
    try {
      const serverSummaries = await database.getServerSummaries()
      const onlineServers = serverSummaries.filter((server) => server.online === true).length
      const knownServers = serverSummaries.filter((server) => server.online !== null).length
      const totalPlayers = serverSummaries.reduce(
        (total, server) => total + (typeof server.playersOnline === 'number' ? server.playersOnline : 0),
        0,
      )

      response.setHeader('Cache-Control', 'no-store')
      response.json({
        servers: serverSummaries,
        network: {
          status:
            knownServers === serverSummaries.length && onlineServers === serverSummaries.length
              ? 'operational'
              : 'degraded',
          onlineServers,
          totalServers: serverSummaries.length,
          totalPlayers,
          pollIntervalMs: Math.max(pollIntervalMs, 5_000),
        },
        generatedAt: new Date().toISOString(),
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/servers/:serverId', async (request, response, next) => {
    try {
      const summaries = await database.getServerSummaries()
      const summary = summaries.find((server) => server.id === request.params.serverId)

      if (!summary) {
        response.status(404).json({ message: 'Server not found' })
        return
      }

      const range = getHistoryRange(request.query.range)
      const [history, events] = await Promise.all([
        database.getServerHistory(request.params.serverId, range),
        database.getServerEvents(request.params.serverId),
      ])

      response.setHeader('Cache-Control', 'no-store')
      response.json({ server: summary, history, events, range })
    } catch (error) {
      next(error)
    }
  })

  const frontendDirectory = path.resolve('dist')
  if (existsSync(frontendDirectory)) {
    app.use(express.static(frontendDirectory, { index: false, maxAge: '1h' }))
    app.use((request, response, next) => {
      if (
        request.method === 'GET' &&
        !request.path.startsWith('/api/') &&
        request.accepts('html')
      ) {
        response.sendFile(path.join(frontendDirectory, 'index.html'))
        return
      }
      next()
    })
  }

  app.use(
    (
      error: unknown,
      _request: express.Request,
      response: express.Response,
      _next: express.NextFunction,
    ) => {
      console.error('[api] Unhandled request error:', error)
      response.status(500).json({ message: 'Internal server error' })
    },
  )

  const httpServer = app.listen(port, '0.0.0.0', () => {
    console.info(`[api] Server monitor listening on port ${port}`)
    console.info(`[monitor] Tracking ${servers.length} Minecraft server(s)`)
  })

  const shutdown = async (signal: string): Promise<void> => {
    console.info(`[api] Received ${signal}, shutting down`)
    monitorService.stop()
    clearInterval(cleanupTimer)
    httpServer.close()
    await closeRconConnections()
    await database.close()
    process.exit(0)
  }

  process.once('SIGTERM', () => void shutdown('SIGTERM'))
  process.once('SIGINT', () => void shutdown('SIGINT'))
}

startApplication().catch((error: unknown) => {
  console.error('[startup] Failed to start server monitor:', error)
  process.exit(1)
})
