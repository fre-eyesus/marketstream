"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { REJECT_SPIKE_SILENCE_CMD } from "@/lib/silence-cmd";

type Instrument = {
  symbol: string;
  name: string;
  exchange: string;
};

type Tick = {
  type: "tick";
  symbol: string;
  price: number;
  volume: number;
  ts: string;
  source?: string;
};

type Bar = {
  type: "bar";
  symbol: string;
  interval: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  startTs: string;
  endTs: string;
};

type AlertRule = {
  id: string;
  userId: string;
  symbol: string;
  condition: "above" | "below" | "crosses";
  threshold: number;
  active: boolean;
  createdAt: string;
};

type AlertEvent = {
  type: "alert.triggered";
  alertId: string;
  userId?: string;
  symbol: string;
  condition: string;
  threshold: number;
  price: number;
  ts: string;
};

type User = {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
};

type Props = {
  instruments: Instrument[];
  apiUrl: string;
  wsUrl: string;
  ingestionUrl: string;
  grafanaUrl: string;
  alertmanagerUrl: string;
  prometheusUrl: string;
};

const TOKEN_KEY = "marketstream.authToken";

function formatExpiresIn(seconds: number): string {
  if (seconds <= 0) return "expired";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  const hours = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

/** Prefer CORS-exposed header, then JSON body `requestId` for support correlation. */
function readRequestId(
  res: Response,
  body?: { requestId?: string }
): string | null {
  const header = res.headers.get("X-Request-Id") ?? res.headers.get("x-request-id");
  if (header && header.trim()) return header.trim();
  if (typeof body?.requestId === "string" && body.requestId.trim()) {
    return body.requestId.trim();
  }
  return null;
}

function formatApiError(
  fallback: string,
  res: Response,
  body?: { error?: string; requestId?: string }
): { message: string; requestId: string | null } {
  const requestId = readRequestId(res, body);
  const base = body?.error ?? fallback;
  return {
    message: requestId ? `${base} (request ${requestId})` : base,
    requestId,
  };
}

export function MarketDashboard({
  instruments,
  apiUrl,
  wsUrl,
  ingestionUrl,
  grafanaUrl,
  alertmanagerUrl,
  prometheusUrl,
}: Props) {
  const grafanaSliUrl = `${grafanaUrl.replace(/\/$/, "")}/d/marketstream-platform-sli`;
  const alertmanagerSilencesUrl = `${alertmanagerUrl.replace(/\/$/, "")}/#/silences`;
  const prometheusAlertsUrl = `${prometheusUrl.replace(/\/$/, "")}/alerts`;

  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [expiresIn, setExpiresIn] = useState<number | null>(null);
  const [activeSessions, setActiveSessions] = useState<number | null>(null);
  const [loginEmail, setLoginEmail] = useState("demo@marketstream.local");
  const [connected, setConnected] = useState(false);
  const [ticks, setTicks] = useState<Record<string, Tick>>({});
  const [selected, setSelected] = useState(instruments[0]?.symbol ?? "AAPL");
  const selectedRef = useRef(selected);
  const [bars, setBars] = useState<Bar[]>([]);
  const [recentTicks, setRecentTicks] = useState<Tick[]>([]);
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [liveAlerts, setLiveAlerts] = useState<AlertEvent[]>([]);
  const [condition, setCondition] = useState<AlertRule["condition"]>("above");
  const [threshold, setThreshold] = useState("190");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastRequestId, setLastRequestId] = useState<string | null>(null);
  const [requestIdCopied, setRequestIdCopied] = useState(false);
  const [platformReady, setPlatformReady] = useState<
    "unknown" | "ready" | "degraded"
  >("unknown");
  const [platformHint, setPlatformHint] = useState<string>(
    "Polling /platform/ready…"
  );
  const [coldStartGraceSec, setColdStartGraceSec] = useState<number | null>(
    null
  );
  const [coldStartRemainingSec, setColdStartRemainingSec] = useState<
    number | null
  >(null);
  const [tokenCopied, setTokenCopied] = useState(false);
  const [silenceCmdCopied, setSilenceCmdCopied] = useState(false);
  const [silenceCmd, setSilenceCmd] = useState(REJECT_SPIKE_SILENCE_CMD);
  const [silenceCmdFromMeta, setSilenceCmdFromMeta] = useState(false);
  const [authTokenTtlSec, setAuthTokenTtlSec] = useState<number | null>(null);
  const [authMaxSessionsPerUser, setAuthMaxSessionsPerUser] = useState<
    number | null
  >(null);
  const [wsPeers, setWsPeers] = useState<number | null>(null);
  const [ingestRejects, setIngestRejects] = useState<Record<
    string,
    number
  > | null>(null);
  const [ingestRejectsSource, setIngestRejectsSource] = useState<
    "meta" | "health" | null
  >(null);
  const metaRejectsActiveRef = useRef(false);
  const [ingestApiKeyGate, setIngestApiKeyGate] = useState<boolean | null>(
    null
  );

  function rememberRequestId(requestId: string | null) {
    if (requestId) setLastRequestId(requestId);
  }

  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);

  useEffect(() => {
    const saved = window.localStorage.getItem(TOKEN_KEY);
    if (saved) setToken(saved);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const wsHttpUrl = wsUrl.replace(/^ws/i, "http");
    async function pollWsHealth() {
      try {
        const res = await fetch(`${wsHttpUrl}/health`);
        const body = (await res.json().catch(() => ({}))) as {
          clients?: number;
        };
        if (!cancelled && typeof body.clients === "number") {
          setWsPeers(body.clients);
        }
      } catch {
        if (!cancelled) setWsPeers(null);
      }
    }
    void pollWsHealth();
    const timer = window.setInterval(() => void pollWsHealth(), 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [wsUrl]);

  useEffect(() => {
    let cancelled = false;
    async function pollIngestHealth() {
      try {
        const res = await fetch(`${ingestionUrl}/health`);
        const body = (await res.json().catch(() => ({}))) as {
          rejectsByReason?: Record<string, number>;
          apiKeyGate?: boolean;
        };
        if (cancelled) return;
        setIngestApiKeyGate(
          typeof body.apiKeyGate === "boolean" ? body.apiKeyGate : null
        );
        // Prefer CORS-free /meta Prometheus totals; health is the fallback path.
        if (metaRejectsActiveRef.current) return;
        if (
          body.rejectsByReason &&
          typeof body.rejectsByReason === "object" &&
          !Array.isArray(body.rejectsByReason)
        ) {
          setIngestRejects(body.rejectsByReason);
        } else {
          setIngestRejects({});
        }
        setIngestRejectsSource("health");
      } catch {
        if (!cancelled) {
          setIngestApiKeyGate(null);
          if (!metaRejectsActiveRef.current) {
            setIngestRejects(null);
            setIngestRejectsSource(null);
          }
        }
      }
    }
    void pollIngestHealth();
    const timer = window.setInterval(() => void pollIngestHealth(), 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [ingestionUrl]);

  useEffect(() => {
    let cancelled = false;
    async function loadMeta() {
      try {
        const res = await fetch(`${apiUrl}/meta`);
        const body = (await res.json().catch(() => ({}))) as {
          authTokenTtlSec?: number;
          authMaxSessionsPerUser?: number;
          platformReadyColdStartGraceSec?: number;
          platformReadyColdStartRemainingSec?: number;
          rejectSpikeSilenceCmd?: string;
          ingestRejectsByReason?: Record<string, number>;
        };
        if (cancelled) return;
        if (
          typeof body.authTokenTtlSec === "number" &&
          Number.isFinite(body.authTokenTtlSec) &&
          body.authTokenTtlSec > 0
        ) {
          setAuthTokenTtlSec(Math.floor(body.authTokenTtlSec));
        }
        if (
          typeof body.authMaxSessionsPerUser === "number" &&
          Number.isFinite(body.authMaxSessionsPerUser) &&
          body.authMaxSessionsPerUser > 0
        ) {
          setAuthMaxSessionsPerUser(Math.floor(body.authMaxSessionsPerUser));
        }
        if (
          typeof body.platformReadyColdStartGraceSec === "number" &&
          Number.isFinite(body.platformReadyColdStartGraceSec)
        ) {
          setColdStartGraceSec(body.platformReadyColdStartGraceSec);
        }
        if (
          typeof body.platformReadyColdStartRemainingSec === "number" &&
          Number.isFinite(body.platformReadyColdStartRemainingSec)
        ) {
          setColdStartRemainingSec(
            Math.max(0, Math.floor(body.platformReadyColdStartRemainingSec))
          );
        }
        if (
          typeof body.rejectSpikeSilenceCmd === "string" &&
          body.rejectSpikeSilenceCmd.trim()
        ) {
          setSilenceCmd(body.rejectSpikeSilenceCmd.trim());
          setSilenceCmdFromMeta(true);
        }
        if (
          body.ingestRejectsByReason &&
          typeof body.ingestRejectsByReason === "object" &&
          !Array.isArray(body.ingestRejectsByReason)
        ) {
          metaRejectsActiveRef.current = true;
          setIngestRejects(body.ingestRejectsByReason);
          setIngestRejectsSource("meta");
        } else {
          metaRejectsActiveRef.current = false;
        }
      } catch {
        metaRejectsActiveRef.current = false;
        /* meta is advisory; platform poll / health fallback still run */
      }
    }
    void loadMeta();
    const timer = window.setInterval(() => void loadMeta(), 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [apiUrl]);

  useEffect(() => {
    let cancelled = false;
    async function pollPlatform() {
      try {
        const res = await fetch(`${apiUrl}/platform/ready`);
        const body = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          coldStartRemainingSec?: number;
          dependencies?: Array<{
            name?: string;
            ok?: boolean;
            error?: string;
          }>;
        };
        if (cancelled) return;
        if (
          typeof body.coldStartRemainingSec === "number" &&
          Number.isFinite(body.coldStartRemainingSec)
        ) {
          setColdStartRemainingSec(
            Math.max(0, Math.floor(body.coldStartRemainingSec))
          );
        }
        if (body.ok === true) {
          setPlatformReady("ready");
          setPlatformHint("All platform dependency /ready probes passed");
          return;
        }
        setPlatformReady("degraded");
        const failed = (body.dependencies ?? [])
          .filter((dep) => dep.ok === false)
          .map((dep) => {
            const name = dep.name ?? "service";
            return dep.error ? `${name} (${dep.error})` : name;
          });
        if (failed.length > 0) {
          setPlatformHint(`Failing: ${failed.join(", ")}`);
        } else {
          setPlatformHint(
            "One or more services are not ready (see GET /platform/ready)"
          );
        }
      } catch {
        if (!cancelled) {
          setPlatformReady("degraded");
          setPlatformHint("Could not reach API /platform/ready");
        }
      }
    }
    void pollPlatform();
    const timer = window.setInterval(() => void pollPlatform(), 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [apiUrl]);

  useEffect(() => {
    if (coldStartRemainingSec === null || coldStartRemainingSec <= 0) return;
    const timer = window.setInterval(() => {
      setColdStartRemainingSec((prev) =>
        prev === null ? prev : Math.max(0, prev - 1)
      );
    }, 1000);
    return () => window.clearInterval(timer);
  }, [coldStartRemainingSec === null || coldStartRemainingSec <= 0]);

  useEffect(() => {
    if (!token) {
      setUser(null);
      setExpiresIn(null);
      setActiveSessions(null);
      setRules([]);
      return;
    }
    let cancelled = false;
    async function loadMe() {
      const res = await fetch(`${apiUrl}/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        window.localStorage.removeItem(TOKEN_KEY);
        if (!cancelled) {
          setToken(null);
          setUser(null);
          setExpiresIn(null);
          setActiveSessions(null);
        }
        return;
      }
      const body = (await res.json()) as
        | User
        | { user: User; expiresIn?: number; activeSessions?: number };
      if (cancelled) return;
      if ("user" in body && body.user) {
        setUser(body.user);
        setExpiresIn(
          typeof body.expiresIn === "number" ? body.expiresIn : null
        );
        setActiveSessions(
          typeof body.activeSessions === "number" ? body.activeSessions : null
        );
      } else {
        setUser(body as User);
        setExpiresIn(null);
        setActiveSessions(null);
      }
    }
    void loadMe().catch(() => undefined);
    const refresh = window.setInterval(() => void loadMe().catch(() => undefined), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(refresh);
    };
  }, [apiUrl, token]);

  useEffect(() => {
    if (expiresIn === null) return;
    const timer = window.setInterval(() => {
      setExpiresIn((prev) => (prev === null ? prev : Math.max(0, prev - 1)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [expiresIn === null]);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let closed = false;
    let retryMs = 500;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

    const connect = () => {
      if (closed) return;
      socket = new WebSocket(wsUrl);
      socket.onopen = () => {
        setConnected(true);
        retryMs = 500;
        socket?.send(JSON.stringify({ action: "subscribe_all" }));
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        heartbeatTimer = setInterval(() => {
          if (socket?.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ action: "ping" }));
          }
        }, 25_000);
      };
      socket.onclose = () => {
        setConnected(false);
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = undefined;
        }
        if (closed) return;
        retryTimer = setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 2, 8000);
      };
      socket.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as {
            channel: string;
            data: Tick | Bar | AlertEvent | { message?: string };
          };
          if (
            msg.channel === "system" &&
            (msg.data as { message?: string })?.message === "pong"
          ) {
            return;
          }
          if (msg.channel.includes("ticks") && (msg.data as Tick)?.type === "tick") {
            const tick = msg.data as Tick;
            setTicks((prev) => ({ ...prev, [tick.symbol]: tick }));
          }
          if (msg.channel.includes("bars") && (msg.data as Bar)?.type === "bar") {
            const bar = msg.data as Bar;
            setBars((prev) => {
              if (bar.symbol !== selectedRef.current) return prev;
              const without = prev.filter((row) => row.startTs !== bar.startTs);
              return [bar, ...without].slice(0, 20);
            });
          }
          if (
            msg.channel.includes("alerts") &&
            (msg.data as AlertEvent)?.type === "alert.triggered"
          ) {
            const alert = msg.data as AlertEvent;
            setLiveAlerts((prev) => [alert, ...prev].slice(0, 20));
          }
        } catch {
          // ignore
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      socket?.close();
    };
  }, [wsUrl]);

  useEffect(() => {
    let cancelled = false;
    async function loadHistory() {
      try {
        const [barsRes, ticksRes] = await Promise.all([
          fetch(`${apiUrl}/bars/${selected}?interval=1s&limit=20`),
          fetch(`${apiUrl}/ticks/${selected}?limit=20`),
        ]);
        if (barsRes.ok) {
          const data = (await barsRes.json()) as Bar[];
          if (!cancelled) setBars(data);
        }
        if (ticksRes.ok) {
          const data = (await ticksRes.json()) as Tick[];
          if (!cancelled) setRecentTicks(data);
        }
      } catch {
        // ignore transient API errors
      }
    }
    void loadHistory();
    const timer = window.setInterval(() => void loadHistory(), 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [apiUrl, selected]);

  async function refreshRules(authToken: string) {
    const res = await fetch(`${apiUrl}/alerts`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    if (!res.ok) throw new Error("Failed to load alerts");
    setRules((await res.json()) as AlertRule[]);
  }

  useEffect(() => {
    if (!token) return;
    void refreshRules(token).catch(() => undefined);
  }, [apiUrl, token]);

  const ownedLiveAlerts = useMemo(() => {
    if (!user) return [];
    return liveAlerts.filter(
      (alert) => !alert.userId || alert.userId === user.id
    );
  }, [liveAlerts, user]);

  async function login() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${apiUrl}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: loginEmail.trim() }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
          requestId?: string;
        };
        const formatted = formatApiError(
          `Login failed (${res.status})`,
          res,
          body
        );
        rememberRequestId(formatted.requestId);
        throw new Error(formatted.message);
      }
      rememberRequestId(readRequestId(res));
      const session = (await res.json()) as {
        token: string;
        expiresIn?: number;
        activeSessions?: number;
        user: User;
      };
      window.localStorage.setItem(TOKEN_KEY, session.token);
      setToken(session.token);
      setUser(session.user);
      setExpiresIn(
        typeof session.expiresIn === "number" ? session.expiresIn : null
      );
      setActiveSessions(
        typeof session.activeSessions === "number"
          ? session.activeSessions
          : null
      );
      await refreshRules(session.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    setBusy(true);
    try {
      if (token) {
        await fetch(`${apiUrl}/auth/logout`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => undefined);
      }
    } finally {
      window.localStorage.removeItem(TOKEN_KEY);
      setToken(null);
      setUser(null);
      setExpiresIn(null);
      setActiveSessions(null);
      setRules([]);
      setBusy(false);
    }
  }

  async function logoutAll() {
    setBusy(true);
    try {
      if (token) {
        await fetch(`${apiUrl}/auth/logout-all`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => undefined);
      }
    } finally {
      window.localStorage.removeItem(TOKEN_KEY);
      setToken(null);
      setUser(null);
      setExpiresIn(null);
      setActiveSessions(null);
      setRules([]);
      setBusy(false);
    }
  }

  async function createAlert() {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      const value = Number(threshold);
      if (!Number.isFinite(value) || value <= 0) {
        throw new Error("Threshold must be a positive number");
      }
      const res = await fetch(`${apiUrl}/alerts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          symbol: selected,
          condition,
          threshold: value,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
          requestId?: string;
        };
        const formatted = formatApiError(
          `Create failed (${res.status})`,
          res,
          body
        );
        rememberRequestId(formatted.requestId);
        throw new Error(formatted.message);
      }
      rememberRequestId(readRequestId(res));
      await refreshRules(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function removeAlert(id: string) {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${apiUrl}/alerts/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
          requestId?: string;
        };
        const formatted = formatApiError(
          `Delete failed (${res.status})`,
          res,
          body
        );
        rememberRequestId(formatted.requestId);
        throw new Error(formatted.message);
      }
      rememberRequestId(readRequestId(res));
      await refreshRules(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const rows = useMemo(() => {
    const list = instruments.length
      ? instruments
      : ["AAPL", "MSFT", "GOOGL", "AMZN", "TSLA", "NVDA", "META"].map(
          (symbol) => ({
            symbol,
            name: symbol,
            exchange: "NASDAQ",
          })
        );
    return list;
  }, [instruments]);

  const ingestRejectRows = useMemo(() => {
    if (!ingestRejects) return [];
    return Object.entries(ingestRejects)
      .filter(([, n]) => typeof n === "number" && n > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [ingestRejects]);

  const ingestRejectTotal = useMemo(
    () => ingestRejectRows.reduce((sum, [, n]) => sum + n, 0),
    [ingestRejectRows]
  );

  async function copyToken() {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token);
      setTokenCopied(true);
      window.setTimeout(() => setTokenCopied(false), 2_000);
    } catch {
      setError("Could not copy token to clipboard");
    }
  }

  async function copyLastRequestId() {
    if (!lastRequestId) return;
    try {
      await navigator.clipboard.writeText(lastRequestId);
      setRequestIdCopied(true);
      window.setTimeout(() => setRequestIdCopied(false), 2_000);
    } catch {
      setError("Could not copy request id to clipboard");
    }
  }

  async function copySilenceCmd() {
    try {
      await navigator.clipboard.writeText(silenceCmd);
      setSilenceCmdCopied(true);
      window.setTimeout(() => setSilenceCmdCopied(false), 2_000);
    } catch {
      setError("Could not copy silence_cmd to clipboard");
    }
  }

  return (
    <>
      <section className="panel auth-panel">
        {user ? (
          <div className="auth-row">
            <div>
              Signed in as <strong>{user.displayName}</strong>
              <span className="meta"> · {user.email}</span>
              {expiresIn !== null && (
                <span
                  className="meta"
                  title="Sliding session TTL refreshed on authenticated API calls"
                >
                  {" "}
                  · session {formatExpiresIn(expiresIn)}
                </span>
              )}
              {activeSessions !== null && (
                <span
                  className="meta"
                  title={
                    authMaxSessionsPerUser !== null
                      ? `Live Redis sessions (pruned); cap ${authMaxSessionsPerUser} via AUTH_MAX_SESSIONS_PER_USER`
                      : "Live Redis sessions for this user (after pruning expired tokens)"
                  }
                >
                  {" "}
                  · {activeSessions} active session
                  {activeSessions === 1 ? "" : "s"}
                  {authMaxSessionsPerUser !== null
                    ? ` / ${authMaxSessionsPerUser}`
                    : ""}
                  {authMaxSessionsPerUser !== null &&
                  activeSessions >= authMaxSessionsPerUser
                    ? " (at cap)"
                    : ""}
                </span>
              )}
            </div>
            <div className="auth-actions">
              <button
                type="button"
                disabled={busy || !token}
                onClick={() => void copyToken()}
                title="Copy bearer token for API calls"
              >
                {tokenCopied ? "Copied" : "Copy token"}
              </button>
              <button type="button" disabled={busy} onClick={() => void logout()}>
                Log out
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void logoutAll()}
              >
                Log out all devices
              </button>
            </div>
          </div>
        ) : (
          <div className="alert-form">
            <label>
              Email
              <input
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                placeholder="demo@marketstream.local"
              />
            </label>
            <button type="button" disabled={busy} onClick={() => void login()}>
              Log in
            </button>
            <p className="meta">
              Auth-lite: try demo@marketstream.local,
              trader@marketstream.local, or observer@marketstream.local
              {authTokenTtlSec !== null && (
                <>
                  {" "}
                  · session TTL {formatExpiresIn(authTokenTtlSec)} (sliding)
                </>
              )}
              {authMaxSessionsPerUser !== null && (
                <>
                  {" "}
                  · max {authMaxSessionsPerUser} sessions/user
                </>
              )}
            </p>
            {error && <p className="form-error">{error}</p>}
          </div>
        )}
      </section>

      {lastRequestId && (
        <p className="meta request-id-row" title="Last API X-Request-Id for support correlation">
          Last request id: <code>{lastRequestId}</code>{" "}
          <button
            type="button"
            className="linkish"
            onClick={() => void copyLastRequestId()}
          >
            {requestIdCopied ? "Copied" : "Copy"}
          </button>
        </p>
      )}

      <div className="status-row">
        <div className="status">
          <span className={`dot ${connected ? "live" : ""}`} />
          {connected
            ? "Live stream connected"
            : "Connecting to websocket… (auto-retry)"}
          {wsPeers !== null && (
            <span className="meta">
              {" "}
              · {wsPeers} peer{wsPeers === 1 ? "" : "s"}
            </span>
          )}
        </div>
        <div
          className="status"
          title={platformHint}
          aria-label={platformHint}
        >
          <span
            className={`dot ${platformReady === "ready" ? "live" : ""}`}
          />
          {platformReady === "ready"
            ? "Platform ready"
            : platformReady === "degraded"
              ? "Platform degraded"
              : "Checking platform…"}
          {platformReady !== "ready" &&
            coldStartRemainingSec !== null &&
            coldStartRemainingSec > 0 && (
              <span
                className="meta"
                title={
                  coldStartGraceSec !== null
                    ? `API suppresses not-ready Prometheus metrics for ${coldStartGraceSec}s after process start`
                    : "API suppresses not-ready Prometheus metrics during cold-start grace"
                }
              >
                {" "}
                · grace {formatExpiresIn(coldStartRemainingSec)} left
              </span>
            )}
          {platformReady === "unknown" &&
            coldStartRemainingSec === null &&
            coldStartGraceSec !== null && (
              <span
                className="meta"
                title="API suppresses not-ready Prometheus metrics during this window"
              >
                {" "}
                · cold-start grace {coldStartGraceSec}s
              </span>
            )}
          {platformReady === "degraded" && (
            <span className="meta"> · {platformHint}</span>
          )}
        </div>
        <div
          className="status"
          title={
            ingestRejectsSource === "meta"
              ? "Ingest reject totals from API /meta (Prometheus scrape; CORS-free)"
              : ingestRejectsSource === "health"
                ? "Per-process ingest reject counters from ingestion GET /health (resets on restart)"
                : "Ingest reject counters unavailable"
          }
        >
          <span
            className={`dot ${
              ingestRejects !== null && ingestRejectTotal === 0 ? "live" : ""
            }`}
          />
          {ingestRejects === null
            ? "Ingest rejects unavailable"
            : ingestRejectTotal === 0
              ? "Ingest rejects: none"
              : `Ingest rejects: ${ingestRejectTotal}`}
          {ingestRejectsSource === "meta" && (
            <span className="meta"> · via /meta</span>
          )}
          {ingestApiKeyGate === true && (
            <span className="meta"> · API key gate on</span>
          )}
          {ingestRejectRows.length > 0 && (
            <span className="meta">
              {" "}
              ·{" "}
              {ingestRejectRows
                .map(([reason, n]) => `${reason} ${n}`)
                .join(", ")}
            </span>
          )}
        </div>
      </div>

      <nav className="ops-links" aria-label="Observability deep links">
        <a
          href={grafanaSliUrl}
          target="_blank"
          rel="noreferrer"
          title="Provisioned Grafana Platform SLI dashboard"
        >
          Grafana Platform SLI
        </a>
        <span className="ops-sep" aria-hidden="true">
          ·
        </span>
        <a
          href={alertmanagerSilencesUrl}
          target="_blank"
          rel="noreferrer"
          title="Create or expire Alertmanager silences during reject-spike drills"
        >
          Alertmanager silences
        </a>
        <span className="ops-sep" aria-hidden="true">
          ·
        </span>
        <a
          href={prometheusAlertsUrl}
          target="_blank"
          rel="noreferrer"
          title="Prometheus alert state (reject-spike silence_cmd mirrors GET /meta rejectSpikeSilenceCmd)"
        >
          Prometheus alerts
        </a>
        <span className="ops-sep" aria-hidden="true">
          ·
        </span>
        <button
          type="button"
          className="linkish"
          onClick={() => void copySilenceCmd()}
          title={
            silenceCmdFromMeta
              ? `From GET /meta rejectSpikeSilenceCmd: ${silenceCmd}`
              : `Shared fallback (API /meta not loaded yet): ${silenceCmd}`
          }
          data-silence-source={silenceCmdFromMeta ? "meta" : "shared"}
          aria-live="polite"
        >
          {silenceCmdCopied
            ? "Copied silence_cmd"
            : silenceCmdFromMeta
              ? "Copy silence_cmd"
              : "Copy silence_cmd (shared)"}
        </button>
      </nav>

      <div className="grid" style={{ marginTop: "1rem" }}>
        {rows.map((instrument) => {
          const tick = ticks[instrument.symbol];
          return (
            <button
              key={instrument.symbol}
              type="button"
              className={`tile ${selected === instrument.symbol ? "selected" : ""}`}
              onClick={() => setSelected(instrument.symbol)}
              style={{
                textAlign: "left",
                cursor: "pointer",
                color: "inherit",
                width: "100%",
              }}
            >
              <div className="symbol">{instrument.symbol}</div>
              <div className="price">
                {tick ? tick.price.toFixed(2) : "—"}
              </div>
              <div className="meta">
                {instrument.name} · {instrument.exchange}
              </div>
            </button>
          );
        })}
      </div>

      <section className="panel">
        <h2>Recent 1s bars · {selected}</h2>
        <table>
          <thead>
            <tr>
              <th>Start</th>
              <th>O</th>
              <th>H</th>
              <th>L</th>
              <th>C</th>
              <th>Vol</th>
            </tr>
          </thead>
          <tbody>
            {bars.map((bar) => {
              const up = bar.close >= bar.open;
              return (
                <tr key={`${bar.symbol}-${bar.startTs}`}>
                  <td>{new Date(bar.startTs).toLocaleTimeString()}</td>
                  <td>{bar.open.toFixed(2)}</td>
                  <td>{bar.high.toFixed(2)}</td>
                  <td>{bar.low.toFixed(2)}</td>
                  <td className={up ? "up" : "down"}>{bar.close.toFixed(2)}</td>
                  <td>{bar.volume.toFixed(0)}</td>
                </tr>
              );
            })}
            {bars.length === 0 && (
              <tr>
                <td colSpan={6}>Waiting for bars…</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      <section className="panel">
        <h2>Recent ticks · {selected}</h2>
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Price</th>
              <th>Vol</th>
              <th>Source</th>
            </tr>
          </thead>
          <tbody>
            {recentTicks.map((tick) => (
              <tr key={`${tick.symbol}-${tick.ts}-${tick.price}-${tick.volume}`}>
                <td>{new Date(tick.ts).toLocaleTimeString()}</td>
                <td>{tick.price.toFixed(2)}</td>
                <td>{tick.volume.toFixed(0)}</td>
                <td>{tick.source ?? "—"}</td>
              </tr>
            ))}
            {recentTicks.length === 0 && (
              <tr>
                <td colSpan={4}>Waiting for ticks…</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      <section className="panel">
        <h2>Your alert rules</h2>
        {!user ? (
          <p className="meta">Log in to manage alerts you own.</p>
        ) : (
          <>
            <div className="alert-form">
              <label>
                Symbol
                <strong>{selected}</strong>
              </label>
              <label>
                Condition
                <select
                  value={condition}
                  onChange={(e) =>
                    setCondition(e.target.value as AlertRule["condition"])
                  }
                >
                  <option value="above">above</option>
                  <option value="below">below</option>
                  <option value="crosses">crosses</option>
                </select>
              </label>
              <label>
                Threshold
                <input
                  value={threshold}
                  onChange={(e) => setThreshold(e.target.value)}
                  inputMode="decimal"
                />
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={() => void createAlert()}
              >
                Add alert
              </button>
            </div>
            {error && <p className="form-error">{error}</p>}
            <table>
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Condition</th>
                  <th>Threshold</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {rules.map((rule) => (
                  <tr key={rule.id}>
                    <td>{rule.symbol}</td>
                    <td>{rule.condition}</td>
                    <td>{rule.threshold}</td>
                    <td>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void removeAlert(rule.id)}
                      >
                        Disable
                      </button>
                    </td>
                  </tr>
                ))}
                {rules.length === 0 && (
                  <tr>
                    <td colSpan={4}>No active alerts for this account</td>
                  </tr>
                )}
              </tbody>
            </table>
          </>
        )}
      </section>

      <section className="panel">
        <h2>Live alerts{user ? " · yours" : ""}</h2>
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Symbol</th>
              <th>Condition</th>
              <th>Price</th>
            </tr>
          </thead>
          <tbody>
            {(user ? ownedLiveAlerts : liveAlerts).map((alert) => (
              <tr key={`${alert.alertId}-${alert.ts}`}>
                <td>{new Date(alert.ts).toLocaleTimeString()}</td>
                <td>{alert.symbol}</td>
                <td>
                  {alert.condition} {alert.threshold}
                </td>
                <td>{alert.price.toFixed(2)}</td>
              </tr>
            ))}
            {(user ? ownedLiveAlerts : liveAlerts).length === 0 && (
              <tr>
                <td colSpan={4}>No alerts yet</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
    </>
  );
}
