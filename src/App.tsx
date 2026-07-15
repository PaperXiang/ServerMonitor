import { useCallback, useEffect, useMemo, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import {
  Activity,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Clock3,
  Copy,
  Gauge,
  Gamepad2,
  History,
  RefreshCw,
  Server as ServerIcon,
  Signal,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import './App.css'

type HistoryRange = '24h' | '7d' | '30d'

interface PlayerSample {
  id: string
  name: string
}

interface ServerSummary {
  id: string
  name: string
  address: string
  description: string
  category: string
  accent: string
  icon: string | null
  checkedAt: string | null
  online: boolean | null
  latencyMs: number | null
  playersOnline: number | null
  playersMax: number | null
  playerSample: PlayerSample[]
  tps: number | null
  motd: string | null
  version: string | null
  rconAvailable: boolean
  uptime24h: number | null
  uptime7d: number | null
}

interface NetworkSummary {
  status: 'operational' | 'degraded'
  onlineServers: number
  totalServers: number
  totalPlayers: number
  pollIntervalMs: number
}

interface OverviewResponse {
  servers: ServerSummary[]
  network: NetworkSummary
  generatedAt: string
}

interface HistoryPoint {
  timestamp: string
  availability: number | null
  latencyMs: number | null
  playersOnline: number | null
  tps: number | null
}

interface ServerEvent {
  occurredAt: string
  type: 'offline' | 'recovered'
}

interface ServerDetailResponse {
  server: ServerSummary
  history: HistoryPoint[]
  events: ServerEvent[]
  range: HistoryRange
}

type ServerAccentStyle = CSSProperties & { '--server-accent': string }

const rangeLabels: Record<HistoryRange, string> = {
  '24h': '24 小时',
  '7d': '7 天',
  '30d': '30 天',
}

function formatMetric(value: number | null, digits = 0): string {
  if (value === null || !Number.isFinite(value)) {
    return '--'
  }

  return value.toFixed(digits)
}

function formatTimestamp(timestamp: string | null): string {
  if (!timestamp) {
    return '等待首次检测'
  }

  return new Intl.DateTimeFormat('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(timestamp))
}

function formatChartTime(timestamp: string, range: HistoryRange): string {
  const formatOptions: Intl.DateTimeFormatOptions =
    range === '24h'
      ? { hour: '2-digit', minute: '2-digit' }
      : { month: 'numeric', day: 'numeric' }

  return new Intl.DateTimeFormat('zh-CN', formatOptions).format(new Date(timestamp))
}

function ServerAvatar({ server, compact = false }: { server: ServerSummary; compact?: boolean }) {
  const style = { '--server-accent': server.accent } as ServerAccentStyle

  return (
    <div className={`server-avatar ${compact ? 'server-avatar--compact' : ''}`} style={style}>
      {server.icon ? (
        <img src={server.icon} alt={`${server.name} 服务器图标`} />
      ) : (
        <Gamepad2 aria-hidden="true" />
      )}
    </div>
  )
}

function StatusPill({ online }: { online: boolean | null }) {
  if (online === null) {
    return <span className="status-pill status-pill--pending">检测中</span>
  }

  return (
    <span className={`status-pill ${online ? 'status-pill--online' : 'status-pill--offline'}`}>
      <span className="status-pill__dot" />
      {online ? '在线' : '离线'}
    </span>
  )
}

function MetricCard({
  icon,
  label,
  value,
  detail,
  tone = 'neutral',
}: {
  icon: ReactNode
  label: string
  value: string
  detail: string
  tone?: 'neutral' | 'green' | 'amber'
}) {
  return (
    <article className={`metric-card metric-card--${tone}`}>
      <div className="metric-card__icon">{icon}</div>
      <div>
        <span className="metric-card__label">{label}</span>
        <strong className="metric-card__value">{value}</strong>
        <span className="metric-card__detail">{detail}</span>
      </div>
    </article>
  )
}

function EmptyChart({ message }: { message: string }) {
  return (
    <div className="empty-chart">
      <Activity aria-hidden="true" />
      <span>{message}</span>
    </div>
  )
}

function App() {
  const [overview, setOverview] = useState<OverviewResponse | null>(null)
  const [details, setDetails] = useState<ServerDetailResponse | null>(null)
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null)
  const [historyRange, setHistoryRange] = useState<HistoryRange>('24h')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copiedServerId, setCopiedServerId] = useState<string | null>(null)

  const loadOverview = useCallback(async () => {
    const response = await fetch('/api/servers', { cache: 'no-store' })
    if (!response.ok) {
      throw new Error('状态服务暂时不可用')
    }

    const nextOverview = (await response.json()) as OverviewResponse
    setOverview(nextOverview)
    setSelectedServerId((currentId) => currentId ?? nextOverview.servers[0]?.id ?? null)
    setError(null)
  }, [])

  const loadDetails = useCallback(async (serverId: string, range: HistoryRange) => {
    const response = await fetch(`/api/servers/${encodeURIComponent(serverId)}?range=${range}`, {
      cache: 'no-store',
    })
    if (!response.ok) {
      throw new Error('无法读取服务器历史数据')
    }

    const nextDetails = (await response.json()) as ServerDetailResponse
    setDetails(nextDetails)
  }, [])

  useEffect(() => {
    let active = true

    void loadOverview()
      .catch((loadError: unknown) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : '无法连接状态服务')
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false)
        }
      })

    const refreshTimer = window.setInterval(() => {
      void loadOverview().catch(() => undefined)
    }, 30_000)

    return () => {
      active = false
      window.clearInterval(refreshTimer)
    }
  }, [loadOverview])

  useEffect(() => {
    if (!selectedServerId) {
      setDetails(null)
      return
    }

    setDetails(null)
    void loadDetails(selectedServerId, historyRange).catch(() => setDetails(null))
  }, [historyRange, loadDetails, selectedServerId])

  const selectedServer = useMemo(
    () => overview?.servers.find((server) => server.id === selectedServerId) ?? null,
    [overview, selectedServerId],
  )

  const chartData = useMemo(
    () =>
      (details?.history ?? []).map((point) => ({
        ...point,
        label: formatChartTime(point.timestamp, historyRange),
      })),
    [details, historyRange],
  )

  const refreshAllData = async () => {
    setRefreshing(true)
    try {
      await loadOverview()
      if (selectedServerId) {
        await loadDetails(selectedServerId, historyRange)
      }
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : '刷新失败')
    } finally {
      setRefreshing(false)
    }
  }

  const copyServerAddress = async (server: ServerSummary) => {
    await navigator.clipboard.writeText(server.address)
    setCopiedServerId(server.id)
    window.setTimeout(() => setCopiedServerId(null), 1_600)
  }

  const allOperational = overview?.network.status === 'operational'

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand__mark" aria-hidden="true">
            <span className="brand__cube" />
            <Activity />
          </div>
          <div>
            <strong>BlockPulse</strong>
            <span>SERVER STATUS</span>
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="主导航">
          <a className="sidebar-nav__item sidebar-nav__item--active" href="#status">
            <Signal aria-hidden="true" />
            实时状态
          </a>
          <a className="sidebar-nav__item" href="#history">
            <History aria-hidden="true" />
            历史性能
          </a>
        </nav>

        <div className="sidebar__servers">
          <span className="sidebar__label">服务器</span>
          {overview?.servers.map((server) => (
            <button
              className={`sidebar-server ${selectedServerId === server.id ? 'sidebar-server--active' : ''}`}
              key={server.id}
              onClick={() => setSelectedServerId(server.id)}
              type="button"
            >
              <ServerAvatar server={server} compact />
              <span className="sidebar-server__name">{server.name}</span>
              <span
                className={`sidebar-server__state ${server.online ? 'sidebar-server__state--online' : ''}`}
                aria-label={server.online ? '在线' : '离线'}
              />
            </button>
          ))}
        </div>

        <div className="sidebar__footer">
          <div className="sidebar__pulse"><span /> 自动检测运行中</div>
          <p>每 {Math.round((overview?.network.pollIntervalMs ?? 30_000) / 1_000)} 秒更新一次</p>
        </div>
      </aside>

      <main className="main-content" id="status">
        <header className="topbar">
          <div>
            <p className="eyebrow">MINECRAFT NETWORK</p>
            <h1>服务器运行状态</h1>
          </div>
          <div className="topbar__actions">
            <div className="last-update">
              <Clock3 aria-hidden="true" />
              <span>更新于 {formatTimestamp(overview?.generatedAt ?? null)}</span>
            </div>
            <button
              className="icon-button"
              disabled={refreshing}
              onClick={() => void refreshAllData()}
              type="button"
              aria-label="刷新状态"
            >
              <RefreshCw className={refreshing ? 'is-spinning' : ''} aria-hidden="true" />
            </button>
          </div>
        </header>

        {loading ? (
          <div className="loading-state">
            <div className="loading-state__orb"><Activity /></div>
            <strong>正在连接服务器网络</strong>
            <span>读取实时运行数据...</span>
          </div>
        ) : error && !overview ? (
          <div className="error-state">
            <CircleAlert aria-hidden="true" />
            <h2>状态服务暂时不可用</h2>
            <p>{error}</p>
            <button type="button" onClick={() => void refreshAllData()}>重新连接</button>
          </div>
        ) : (
          <>
            <section className={`network-banner ${allOperational ? '' : 'network-banner--degraded'}`}>
              <div className="network-banner__status-icon">
                {allOperational ? <CheckCircle2 aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
              </div>
              <div className="network-banner__copy">
                <span className="network-banner__overline">NETWORK STATUS</span>
                <h2>{allOperational ? '所有系统运行正常' : '部分服务器出现异常'}</h2>
                <p>
                  {allOperational
                    ? '网络中的所有 Minecraft 服务均可正常访问。'
                    : '我们已经检测到服务中断，请留意下方实时状态。'}
                </p>
              </div>
              <div className="network-banner__stats">
                <div><strong>{overview?.network.onlineServers ?? 0}</strong><span>在线服务</span></div>
                <div><strong>{overview?.network.totalPlayers ?? 0}</strong><span>在线玩家</span></div>
                <div><strong>{overview?.network.totalServers ?? 0}</strong><span>监测节点</span></div>
              </div>
            </section>

            <section className="server-section">
              <div className="section-heading">
                <div>
                  <span className="section-heading__eyebrow">LIVE SERVERS</span>
                  <h2>服务器列表</h2>
                </div>
                <span className="section-heading__count">{overview?.servers.length ?? 0} 个服务器</span>
              </div>

              <div className="server-grid">
                {overview?.servers.map((server) => {
                  const serverStyle = { '--server-accent': server.accent } as ServerAccentStyle
                  return (
                    <button
                      className={`server-card ${selectedServerId === server.id ? 'server-card--selected' : ''}`}
                      key={server.id}
                      onClick={() => setSelectedServerId(server.id)}
                      style={serverStyle}
                      type="button"
                    >
                      <div className="server-card__header">
                        <ServerAvatar server={server} />
                        <div className="server-card__identity">
                          <span>{server.category}</span>
                          <h3>{server.name}</h3>
                        </div>
                        <StatusPill online={server.online} />
                      </div>
                      <p className="server-card__motd">{server.motd ?? server.description}</p>
                      <div className="server-card__metrics">
                        <div><Gauge /><span>TPS</span><strong>{formatMetric(server.tps, 1)}</strong></div>
                        <div><Wifi /><span>延迟</span><strong>{formatMetric(server.latencyMs)} ms</strong></div>
                        <div><Users /><span>玩家</span><strong>{formatMetric(server.playersOnline)} / {formatMetric(server.playersMax)}</strong></div>
                      </div>
                      <div className="server-card__footer">
                        <span>{server.version ?? '版本未知'}</span>
                        <span className="server-card__uptime">24h {formatMetric(server.uptime24h, 2)}%</span>
                        <ChevronRight aria-hidden="true" />
                      </div>
                    </button>
                  )
                })}
              </div>
            </section>

            {selectedServer && (
              <section className="detail-section" id="history">
                <div className="detail-header">
                  <div className="detail-header__identity">
                    <ServerAvatar server={selectedServer} />
                    <div>
                      <div className="detail-header__title-row">
                        <h2>{selectedServer.name}</h2>
                        <StatusPill online={selectedServer.online} />
                      </div>
                      <button
                        className="address-button"
                        onClick={() => void copyServerAddress(selectedServer)}
                        type="button"
                      >
                        {selectedServer.address}
                        {copiedServerId === selectedServer.id ? <Check /> : <Copy />}
                      </button>
                    </div>
                  </div>
                  <div className="range-tabs" role="group" aria-label="历史时间范围">
                    {(Object.keys(rangeLabels) as HistoryRange[]).map((range) => (
                      <button
                        className={historyRange === range ? 'range-tabs__active' : ''}
                        key={range}
                        onClick={() => setHistoryRange(range)}
                        type="button"
                      >
                        {rangeLabels[range]}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="metric-grid">
                  <MetricCard
                    icon={<Gauge />}
                    label="当前 TPS"
                    value={formatMetric(selectedServer.tps, 1)}
                    detail={selectedServer.rconAvailable ? 'RCON 数据正常' : 'RCON 暂无数据'}
                    tone={selectedServer.tps !== null && selectedServer.tps >= 18 ? 'green' : 'amber'}
                  />
                  <MetricCard
                    icon={<Wifi />}
                    label="网络延迟"
                    value={`${formatMetric(selectedServer.latencyMs)} ms`}
                    detail="Server List Ping"
                  />
                  <MetricCard
                    icon={<Users />}
                    label="在线玩家"
                    value={`${formatMetric(selectedServer.playersOnline)} / ${formatMetric(selectedServer.playersMax)}`}
                    detail={selectedServer.playerSample.length > 0 ? `${selectedServer.playerSample.length} 位玩家可见` : '玩家列表已隐藏'}
                  />
                  <MetricCard
                    icon={<Activity />}
                    label="7 天可用率"
                    value={`${formatMetric(selectedServer.uptime7d, 3)}%`}
                    detail={`最近检测 ${formatTimestamp(selectedServer.checkedAt)}`}
                    tone="green"
                  />
                </div>

                <div className="availability-panel">
                  <div className="panel-heading">
                    <div>
                      <span>AVAILABILITY</span>
                      <h3>在线状态时间线</h3>
                    </div>
                    <strong>{formatMetric(selectedServer.uptime24h, 3)}%</strong>
                  </div>
                  {chartData.length > 0 ? (
                    <div className="availability-bars" aria-label="服务器在线状态历史">
                      {chartData.slice(-96).map((point) => (
                        <span
                          key={point.timestamp}
                          className={(point.availability ?? 0) >= 99 ? 'is-online' : (point.availability ?? 0) > 0 ? 'is-partial' : 'is-offline'}
                          title={`${point.label}: ${formatMetric(point.availability, 1)}%`}
                        />
                      ))}
                    </div>
                  ) : (
                    <EmptyChart message="历史数据将在首次轮询后显示" />
                  )}
                  <div className="availability-panel__legend"><span>{rangeLabels[historyRange]}前</span><span>现在</span></div>
                </div>

                <div className="charts-grid">
                  <article className="chart-panel">
                    <div className="panel-heading">
                      <div><span>PERFORMANCE</span><h3>TPS 趋势</h3></div>
                      <div className="chart-legend chart-legend--green"><i /> TPS</div>
                    </div>
                    {chartData.length > 0 ? (
                      <div className="chart-container">
                        <ResponsiveContainer width="100%" height="100%">
                          <AreaChart data={chartData} margin={{ top: 12, right: 8, left: -22, bottom: 0 }}>
                            <defs>
                              <linearGradient id="tpsGradient" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stopColor="#45d483" stopOpacity={0.28} />
                                <stop offset="100%" stopColor="#45d483" stopOpacity={0} />
                              </linearGradient>
                            </defs>
                            <CartesianGrid stroke="#24292f" vertical={false} />
                            <XAxis dataKey="label" axisLine={false} tickLine={false} minTickGap={42} />
                            <YAxis domain={[0, 20]} axisLine={false} tickLine={false} ticks={[0, 5, 10, 15, 20]} />
                            <Tooltip contentStyle={{ background: '#171a1f', border: '1px solid #30363d', borderRadius: 12 }} />
                            <Area type="monotone" dataKey="tps" name="TPS" stroke="#45d483" strokeWidth={2.5} fill="url(#tpsGradient)" connectNulls />
                          </AreaChart>
                        </ResponsiveContainer>
                      </div>
                    ) : <EmptyChart message="暂无 TPS 历史数据" />}
                  </article>

                  <article className="chart-panel">
                    <div className="panel-heading">
                      <div><span>LATENCY</span><h3>网络延迟</h3></div>
                      <div className="chart-legend chart-legend--violet"><i /> ms</div>
                    </div>
                    {chartData.length > 0 ? (
                      <div className="chart-container">
                        <ResponsiveContainer width="100%" height="100%">
                          <AreaChart data={chartData} margin={{ top: 12, right: 8, left: -22, bottom: 0 }}>
                            <defs>
                              <linearGradient id="latencyGradient" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stopColor="#8b7cf6" stopOpacity={0.3} />
                                <stop offset="100%" stopColor="#8b7cf6" stopOpacity={0} />
                              </linearGradient>
                            </defs>
                            <CartesianGrid stroke="#24292f" vertical={false} />
                            <XAxis dataKey="label" axisLine={false} tickLine={false} minTickGap={42} />
                            <YAxis axisLine={false} tickLine={false} />
                            <Tooltip contentStyle={{ background: '#171a1f', border: '1px solid #30363d', borderRadius: 12 }} />
                            <Area type="monotone" dataKey="latencyMs" name="延迟" unit=" ms" stroke="#8b7cf6" strokeWidth={2.5} fill="url(#latencyGradient)" connectNulls />
                          </AreaChart>
                        </ResponsiveContainer>
                      </div>
                    ) : <EmptyChart message="暂无延迟历史数据" />}
                  </article>
                </div>

                <div className="bottom-grid">
                  <article className="info-panel">
                    <div className="panel-heading"><div><span>SERVER INFO</span><h3>服务器信息</h3></div><ServerIcon /></div>
                    <dl className="server-info-list">
                      <div><dt>地址</dt><dd>{selectedServer.address}</dd></div>
                      <div><dt>版本</dt><dd>{selectedServer.version ?? '--'}</dd></div>
                      <div><dt>MOTD</dt><dd>{selectedServer.motd ?? selectedServer.description}</dd></div>
                      <div><dt>数据源</dt><dd>Server Ping + RCON</dd></div>
                    </dl>
                  </article>
                  <article className="events-panel">
                    <div className="panel-heading"><div><span>RECENT EVENTS</span><h3>最近事件</h3></div><History /></div>
                    {details?.events.length ? (
                      <div className="event-list">
                        {details.events.slice(0, 5).map((event) => (
                          <div className="event-item" key={`${event.occurredAt}-${event.type}`}>
                            <span className={`event-item__icon event-item__icon--${event.type}`}>
                              {event.type === 'recovered' ? <CheckCircle2 /> : <WifiOff />}
                            </span>
                            <div><strong>{event.type === 'recovered' ? '服务已恢复' : '检测到服务离线'}</strong><span>{formatTimestamp(event.occurredAt)}</span></div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="no-events"><CheckCircle2 /><span>近期没有状态异常</span></div>
                    )}
                  </article>
                </div>
              </section>
            )}
          </>
        )}

        <footer className="site-footer">
          <div><span className="site-footer__dot" /> BlockPulse 监测服务运行中</div>
          <span>为玩家提供透明、实时的服务器状态</span>
        </footer>
      </main>
    </div>
  )
}

export default App
