import { queryMinecraftServer } from './minecraft.js'
import type { MonitorDatabase } from './database.js'
import type { ServerConfig } from './types.js'

export class MonitorService {
  private timer: NodeJS.Timeout | null = null
  private polling = false

  public constructor(
    private readonly servers: ServerConfig[],
    private readonly database: MonitorDatabase,
    private readonly intervalMs: number,
    private readonly retentionDays: number,
  ) {}

  public start(): void {
    void this.pollAllServers()
    this.timer = setInterval(() => void this.pollAllServers(), this.intervalMs)
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private async pollAllServers(): Promise<void> {
    if (this.polling) {
      console.warn('[monitor] Skipping poll because the previous cycle is still running')
      return
    }

    this.polling = true

    try {
      const pollResults = await Promise.allSettled(
        this.servers.map(async (server) => {
          const result = await queryMinecraftServer(server)
          await this.database.storeSnapshot(result)
          const state = result.online ? 'online' : 'offline'
          console.info(`[monitor] ${server.name}: ${state}`)
        }),
      )

      for (const pollResult of pollResults) {
        if (pollResult.status === 'rejected') {
          console.error('[monitor] Failed to store a server check:', pollResult.reason)
        }
      }
    } finally {
      this.polling = false
    }
  }

  public async cleanExpiredData(): Promise<void> {
    await this.database.deleteExpiredData(this.retentionDays)
  }
}
