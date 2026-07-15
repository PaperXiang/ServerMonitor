import pg from 'pg'
import type { QueryResultRow } from 'pg'
import type {
  HistoryRange,
  MonitorResult,
  PlayerSample,
  RangeSettings,
  ServerConfig,
} from './types.js'

const { Pool } = pg

const rangeSettings: Record<HistoryRange, RangeSettings> = {
  '24h': { hours: 24, bucketSeconds: 300 },
  '7d': { hours: 24 * 7, bucketSeconds: 3_600 },
  '30d': { hours: 24 * 30, bucketSeconds: 21_600 },
}

interface DatabaseRow extends QueryResultRow {
  [column: string]: unknown
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null
  }

  const parsedValue = Number(value)
  return Number.isFinite(parsedValue) ? parsedValue : null
}

function toIsoString(value: unknown): string | null {
  if (!value) {
    return null
  }

  const date = value instanceof Date ? value : new Date(String(value))
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function parsePlayerSample(value: unknown): PlayerSample[] {
  if (Array.isArray(value)) {
    return value.filter(
      (player): player is PlayerSample =>
        typeof player === 'object' &&
        player !== null &&
        typeof Reflect.get(player, 'id') === 'string' &&
        typeof Reflect.get(player, 'name') === 'string',
    )
  }

  return []
}

export class MonitorDatabase {
  private readonly pool: pg.Pool

  public constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: Number.parseInt(process.env.DATABASE_POOL_SIZE ?? '10', 10),
    })
  }

  public async initialize(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS monitored_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        display_address TEXT NOT NULL,
        description TEXT NOT NULL,
        category TEXT NOT NULL,
        accent TEXT NOT NULL,
        icon_data TEXT,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS server_snapshots (
        id BIGSERIAL PRIMARY KEY,
        server_id TEXT NOT NULL REFERENCES monitored_servers(id) ON DELETE CASCADE,
        checked_at TIMESTAMPTZ NOT NULL,
        online BOOLEAN NOT NULL,
        latency_ms INTEGER,
        players_online INTEGER,
        players_max INTEGER,
        player_sample JSONB NOT NULL DEFAULT '[]'::JSONB,
        tps NUMERIC(8, 3),
        motd TEXT,
        version TEXT,
        rcon_available BOOLEAN NOT NULL DEFAULT FALSE,
        rcon_error TEXT,
        error_message TEXT
      );

      CREATE INDEX IF NOT EXISTS server_snapshots_server_time_idx
        ON server_snapshots (server_id, checked_at DESC);

      CREATE TABLE IF NOT EXISTS server_events (
        id BIGSERIAL PRIMARY KEY,
        server_id TEXT NOT NULL REFERENCES monitored_servers(id) ON DELETE CASCADE,
        occurred_at TIMESTAMPTZ NOT NULL,
        event_type TEXT NOT NULL CHECK (event_type IN ('offline', 'recovered'))
      );

      CREATE INDEX IF NOT EXISTS server_events_server_time_idx
        ON server_events (server_id, occurred_at DESC);
    `)
  }

  public async syncServers(servers: ServerConfig[]): Promise<void> {
    const client = await this.pool.connect()

    try {
      await client.query('BEGIN')
      await client.query('UPDATE monitored_servers SET active = FALSE')

      for (const server of servers) {
        await client.query(
          `
            INSERT INTO monitored_servers (
              id, name, host, port, display_address, description, category, accent, active, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, NOW())
            ON CONFLICT (id) DO UPDATE SET
              name = EXCLUDED.name,
              host = EXCLUDED.host,
              port = EXCLUDED.port,
              display_address = EXCLUDED.display_address,
              description = EXCLUDED.description,
              category = EXCLUDED.category,
              accent = EXCLUDED.accent,
              active = TRUE,
              updated_at = NOW()
          `,
          [
            server.id,
            server.name,
            server.host,
            server.port,
            server.displayAddress,
            server.description,
            server.category,
            server.accent,
          ],
        )
      }

      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  public async storeSnapshot(result: MonitorResult): Promise<void> {
    const client = await this.pool.connect()

    try {
      await client.query('BEGIN')
      const previousResult = await client.query<DatabaseRow>(
        `
          SELECT online
          FROM server_snapshots
          WHERE server_id = $1
          ORDER BY checked_at DESC
          LIMIT 1
        `,
        [result.serverId],
      )
      const previousOnline = previousResult.rows[0]?.online

      await client.query(
        `
          INSERT INTO server_snapshots (
            server_id, checked_at, online, latency_ms, players_online, players_max,
            player_sample, tps, motd, version, rcon_available, rcon_error, error_message
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7::JSONB, $8, $9, $10, $11, $12, $13)
        `,
        [
          result.serverId,
          result.checkedAt,
          result.online,
          result.latencyMs,
          result.playersOnline,
          result.playersMax,
          JSON.stringify(result.playerSample),
          result.tps,
          result.motd,
          result.version,
          result.rconAvailable,
          result.rconError,
          result.errorMessage,
        ],
      )

      if (result.iconData) {
        await client.query(
          'UPDATE monitored_servers SET icon_data = $2, updated_at = NOW() WHERE id = $1',
          [result.serverId, result.iconData],
        )
      }

      if (typeof previousOnline === 'boolean' && previousOnline !== result.online) {
        await client.query(
          'INSERT INTO server_events (server_id, occurred_at, event_type) VALUES ($1, $2, $3)',
          [result.serverId, result.checkedAt, result.online ? 'recovered' : 'offline'],
        )
      }

      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  public async getServerSummaries(): Promise<Record<string, unknown>[]> {
    const result = await this.pool.query<DatabaseRow>(`
      SELECT
        server.id,
        server.name,
        server.display_address,
        server.description,
        server.category,
        server.accent,
        server.icon_data,
        latest.checked_at,
        latest.online,
        latest.latency_ms,
        latest.players_online,
        latest.players_max,
        latest.player_sample,
        latest.tps,
        latest.motd,
        latest.version,
        latest.rcon_available,
        uptime.uptime_24h,
        uptime.uptime_7d
      FROM monitored_servers AS server
      LEFT JOIN LATERAL (
        SELECT *
        FROM server_snapshots
        WHERE server_id = server.id
        ORDER BY checked_at DESC
        LIMIT 1
      ) AS latest ON TRUE
      LEFT JOIN LATERAL (
        SELECT
          100 * AVG(CASE WHEN online THEN 1.0 ELSE 0.0 END)
            FILTER (WHERE checked_at >= NOW() - INTERVAL '24 hours') AS uptime_24h,
          100 * AVG(CASE WHEN online THEN 1.0 ELSE 0.0 END)
            FILTER (WHERE checked_at >= NOW() - INTERVAL '7 days') AS uptime_7d
        FROM server_snapshots
        WHERE server_id = server.id
          AND checked_at >= NOW() - INTERVAL '7 days'
      ) AS uptime ON TRUE
      WHERE server.active = TRUE
      ORDER BY server.category, server.name
    `)

    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      address: row.display_address,
      description: row.description,
      category: row.category,
      accent: row.accent,
      icon: row.icon_data,
      checkedAt: toIsoString(row.checked_at),
      online: typeof row.online === 'boolean' ? row.online : null,
      latencyMs: toNullableNumber(row.latency_ms),
      playersOnline: toNullableNumber(row.players_online),
      playersMax: toNullableNumber(row.players_max),
      playerSample: parsePlayerSample(row.player_sample),
      tps: toNullableNumber(row.tps),
      motd: row.motd ?? null,
      version: row.version ?? null,
      rconAvailable: row.rcon_available === true,
      uptime24h: toNullableNumber(row.uptime_24h),
      uptime7d: toNullableNumber(row.uptime_7d),
    }))
  }

  public async getServerHistory(serverId: string, range: HistoryRange): Promise<Record<string, unknown>[]> {
    const settings = rangeSettings[range]
    const result = await this.pool.query<DatabaseRow>(
      `
        SELECT
          TO_TIMESTAMP(FLOOR(EXTRACT(EPOCH FROM checked_at) / $3) * $3) AS timestamp,
          100 * AVG(CASE WHEN online THEN 1.0 ELSE 0.0 END) AS availability,
          AVG(latency_ms) FILTER (WHERE online) AS latency_ms,
          AVG(players_online) FILTER (WHERE online) AS players_online,
          AVG(tps) FILTER (WHERE online) AS tps
        FROM server_snapshots
        WHERE server_id = $1
          AND checked_at >= NOW() - ($2 * INTERVAL '1 hour')
        GROUP BY timestamp
        ORDER BY timestamp
      `,
      [serverId, settings.hours, settings.bucketSeconds],
    )

    return result.rows.map((row) => ({
      timestamp: toIsoString(row.timestamp),
      availability: toNullableNumber(row.availability),
      latencyMs: toNullableNumber(row.latency_ms),
      playersOnline: toNullableNumber(row.players_online),
      tps: toNullableNumber(row.tps),
    }))
  }

  public async getServerEvents(serverId: string, limit = 12): Promise<Record<string, unknown>[]> {
    const result = await this.pool.query<DatabaseRow>(
      `
        SELECT occurred_at, event_type
        FROM server_events
        WHERE server_id = $1
        ORDER BY occurred_at DESC
        LIMIT $2
      `,
      [serverId, limit],
    )

    return result.rows.map((row) => ({
      occurredAt: toIsoString(row.occurred_at),
      type: row.event_type,
    }))
  }

  public async deleteExpiredData(retentionDays: number): Promise<void> {
    await this.pool.query(
      `DELETE FROM server_snapshots WHERE checked_at < NOW() - ($1 * INTERVAL '1 day')`,
      [retentionDays],
    )
    await this.pool.query(
      `DELETE FROM server_events WHERE occurred_at < NOW() - ($1 * INTERVAL '1 day')`,
      [retentionDays],
    )
  }

  public async checkHealth(): Promise<void> {
    await this.pool.query('SELECT 1')
  }

  public async close(): Promise<void> {
    await this.pool.end()
  }
}
