import type { AlertRule, Bar, Instrument, Tick, User } from "@marketstream/schemas";
import { tickApplyKey } from "@marketstream/shared";
import type { DbClient, DbPool } from "./client.js";

export async function upsertInstrument(
  db: DbPool | DbClient,
  instrument: Instrument
): Promise<void> {
  await db.query(
    `INSERT INTO instruments (symbol, name, exchange, currency, tick_size, active)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (symbol) DO UPDATE SET
       name = EXCLUDED.name,
       exchange = EXCLUDED.exchange,
       currency = EXCLUDED.currency,
       tick_size = EXCLUDED.tick_size,
       active = EXCLUDED.active`,
    [
      instrument.symbol,
      instrument.name,
      instrument.exchange,
      instrument.currency,
      instrument.tickSize,
      instrument.active,
    ]
  );
}

export async function listInstruments(db: DbPool | DbClient): Promise<Instrument[]> {
  const result = await db.query<{
    symbol: string;
    name: string;
    exchange: string;
    currency: string;
    tick_size: string;
    active: boolean;
  }>(`SELECT symbol, name, exchange, currency, tick_size, active FROM instruments WHERE active = true ORDER BY symbol`);

  return result.rows.map((row) => ({
    symbol: row.symbol,
    name: row.name,
    exchange: row.exchange,
    currency: row.currency,
    tickSize: Number(row.tick_size),
    active: row.active,
  }));
}

/**
 * Insert a tick row once per `tickApplyKey`. Returns false on redelivery.
 * Releases the ingest claim if the ticks insert fails so Kafka retry can proceed.
 */
export async function insertTick(
  db: DbPool | DbClient,
  tick: Tick
): Promise<boolean> {
  const key = tickApplyKey(tick);
  const claim = await db.query(
    `INSERT INTO tick_ingest_applies (tick_key, symbol, ts)
     VALUES ($1, $2, $3)
     ON CONFLICT (tick_key) DO NOTHING
     RETURNING tick_key`,
    [key, tick.symbol, tick.ts]
  );
  if ((claim.rowCount ?? 0) === 0) {
    return false;
  }
  try {
    await db.query(
      `INSERT INTO ticks (symbol, price, volume, ts, source)
       VALUES ($1, $2, $3, $4, $5)`,
      [tick.symbol, tick.price, tick.volume, tick.ts, tick.source]
    );
  } catch (error) {
    await db
      .query(`DELETE FROM tick_ingest_applies WHERE tick_key = $1`, [key])
      .catch(() => undefined);
    throw error;
  }
  return true;
}

export async function insertBar(db: DbPool | DbClient, bar: Bar): Promise<void> {
  await db.query(
    `INSERT INTO bars (symbol, interval, open, high, low, close, volume, start_ts, end_ts)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (symbol, interval, start_ts) DO UPDATE SET
       high = GREATEST(bars.high, EXCLUDED.high),
       low = LEAST(bars.low, EXCLUDED.low),
       close = EXCLUDED.close,
       volume = EXCLUDED.volume,
       end_ts = EXCLUDED.end_ts`,
    [
      bar.symbol,
      bar.interval,
      bar.open,
      bar.high,
      bar.low,
      bar.close,
      bar.volume,
      bar.startTs,
      bar.endTs,
    ]
  );
}

/** Claim a tick for bar application. Returns false if already applied (redelivery). */
export async function claimBarTickApply(
  db: DbPool | DbClient,
  tick: Tick,
  interval: string,
  bucketStartIso: string
): Promise<boolean> {
  const key = tickApplyKey(tick);
  const claim = await db.query(
    `INSERT INTO bar_tick_applies (tick_key, symbol, interval, bar_start_ts, volume)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tick_key) DO NOTHING
     RETURNING tick_key`,
    [key, tick.symbol, interval, bucketStartIso, tick.volume]
  );
  return (claim.rowCount ?? 0) > 0;
}

/** Release a claim so a failed handler can safely retry. */
export async function releaseBarTickApply(
  db: DbPool | DbClient,
  tick: Tick
): Promise<void> {
  await db.query(`DELETE FROM bar_tick_applies WHERE tick_key = $1`, [
    tickApplyKey(tick),
  ]);
}

/**
 * Merge a late tick into an already-closed bar without replacing full volume.
 * Caller must claim via `claimBarTickApply` first (and release on failure).
 */
export async function mergeLateTickIntoBar(
  db: DbPool | DbClient,
  tick: Tick,
  interval: string,
  bucketStartIso: string
): Promise<void> {
  await db.query(
    `INSERT INTO bars (symbol, interval, open, high, low, close, volume, start_ts, end_ts)
     VALUES ($1, $2, $3, $3, $3, $3, $4, $5, $6)
     ON CONFLICT (symbol, interval, start_ts) DO UPDATE SET
       high = GREATEST(bars.high, EXCLUDED.high),
       low = LEAST(bars.low, EXCLUDED.low),
       close = CASE
         WHEN EXCLUDED.end_ts >= bars.end_ts THEN EXCLUDED.close
         ELSE bars.close
       END,
       volume = bars.volume + EXCLUDED.volume,
       end_ts = GREATEST(bars.end_ts, EXCLUDED.end_ts)`,
    [tick.symbol, interval, tick.price, tick.volume, bucketStartIso, tick.ts]
  );
}

export async function getRecentTicks(
  db: DbPool | DbClient,
  symbol: string,
  limit = 50
): Promise<Tick[]> {
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 500);
  const result = await db.query<{
    symbol: string;
    price: string;
    volume: string;
    ts: Date;
    source: string;
  }>(
    `SELECT symbol, price, volume, ts, source
     FROM ticks
     WHERE symbol = $1
     ORDER BY ts DESC
     LIMIT $2`,
    [symbol, safeLimit]
  );

  return result.rows.map((row) => ({
    type: "tick" as const,
    symbol: row.symbol,
    price: Number(row.price),
    volume: Number(row.volume),
    ts: row.ts.toISOString(),
    source: row.source,
  }));
}

export async function getRecentBars(
  db: DbPool | DbClient,
  symbol: string,
  interval: string,
  limit = 100
): Promise<Bar[]> {
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 500);
  const result = await db.query<{
    symbol: string;
    interval: string;
    open: string;
    high: string;
    low: string;
    close: string;
    volume: string;
    start_ts: Date;
    end_ts: Date;
  }>(
    `SELECT symbol, interval, open, high, low, close, volume, start_ts, end_ts
     FROM bars
     WHERE symbol = $1 AND interval = $2
     ORDER BY start_ts DESC
     LIMIT $3`,
    [symbol, interval, safeLimit]
  );

  return result.rows.map((row) => ({
    type: "bar" as const,
    symbol: row.symbol,
    interval: row.interval as Bar["interval"],
    open: Number(row.open),
    high: Number(row.high),
    low: Number(row.low),
    close: Number(row.close),
    volume: Number(row.volume),
    startTs: row.start_ts.toISOString(),
    endTs: row.end_ts.toISOString(),
  }));
}

function mapUser(row: {
  id: string;
  email: string;
  display_name: string;
  created_at: Date;
}): User {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    createdAt: row.created_at.toISOString(),
  };
}

export async function listUsers(db: DbPool | DbClient): Promise<User[]> {
  const result = await db.query<{
    id: string;
    email: string;
    display_name: string;
    created_at: Date;
  }>(`SELECT id, email, display_name, created_at FROM users ORDER BY created_at`);

  return result.rows.map(mapUser);
}

export async function getUserByEmail(
  db: DbPool | DbClient,
  email: string
): Promise<User | null> {
  const result = await db.query<{
    id: string;
    email: string;
    display_name: string;
    created_at: Date;
  }>(
    `SELECT id, email, display_name, created_at
     FROM users
     WHERE lower(email) = lower($1)
     LIMIT 1`,
    [email]
  );
  const row = result.rows[0];
  return row ? mapUser(row) : null;
}

export async function getUserById(
  db: DbPool | DbClient,
  id: string
): Promise<User | null> {
  const result = await db.query<{
    id: string;
    email: string;
    display_name: string;
    created_at: Date;
  }>(
    `SELECT id, email, display_name, created_at
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [id]
  );
  const row = result.rows[0];
  return row ? mapUser(row) : null;
}

function mapAlertRule(row: {
  id: string;
  user_id: string;
  symbol: string;
  condition: AlertRule["condition"];
  threshold: string;
  active: boolean;
  created_at: Date;
}): AlertRule {
  return {
    id: row.id,
    userId: row.user_id,
    symbol: row.symbol,
    condition: row.condition,
    threshold: Number(row.threshold),
    active: row.active,
    createdAt: row.created_at.toISOString(),
  };
}

export async function listAlertRules(
  db: DbPool | DbClient,
  options?: { activeOnly?: boolean; userId?: string }
): Promise<AlertRule[]> {
  const activeOnly = options?.activeOnly ?? true;
  const userId = options?.userId;
  const result = userId
    ? await db.query<{
        id: string;
        user_id: string;
        symbol: string;
        condition: AlertRule["condition"];
        threshold: string;
        active: boolean;
        created_at: Date;
      }>(
        activeOnly
          ? `SELECT id, user_id, symbol, condition, threshold, active, created_at
             FROM alert_rules
             WHERE active = true AND user_id = $1
             ORDER BY created_at DESC`
          : `SELECT id, user_id, symbol, condition, threshold, active, created_at
             FROM alert_rules
             WHERE user_id = $1
             ORDER BY created_at DESC`,
        [userId]
      )
    : await db.query<{
        id: string;
        user_id: string;
        symbol: string;
        condition: AlertRule["condition"];
        threshold: string;
        active: boolean;
        created_at: Date;
      }>(
        activeOnly
          ? `SELECT id, user_id, symbol, condition, threshold, active, created_at
             FROM alert_rules
             WHERE active = true
             ORDER BY created_at DESC`
          : `SELECT id, user_id, symbol, condition, threshold, active, created_at
             FROM alert_rules
             ORDER BY created_at DESC`
      );

  return result.rows.map(mapAlertRule);
}

export async function getAlertRuleById(
  db: DbPool | DbClient,
  alertId: string
): Promise<AlertRule | null> {
  const result = await db.query<{
    id: string;
    user_id: string;
    symbol: string;
    condition: AlertRule["condition"];
    threshold: string;
    active: boolean;
    created_at: Date;
  }>(
    `SELECT id, user_id, symbol, condition, threshold, active, created_at
     FROM alert_rules
     WHERE id = $1
     LIMIT 1`,
    [alertId]
  );
  const row = result.rows[0];
  return row ? mapAlertRule(row) : null;
}

export async function insertAlertRule(
  db: DbPool | DbClient,
  rule: AlertRule
): Promise<AlertRule> {
  await db.query(
    `INSERT INTO alert_rules (id, user_id, symbol, condition, threshold, active, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      rule.id,
      rule.userId,
      rule.symbol,
      rule.condition,
      rule.threshold,
      rule.active,
      rule.createdAt,
    ]
  );
  return rule;
}

export async function deactivateAlertRule(
  db: DbPool | DbClient,
  alertId: string,
  userId?: string
): Promise<AlertRule | null> {
  const result = userId
    ? await db.query<{
        id: string;
        user_id: string;
        symbol: string;
        condition: AlertRule["condition"];
        threshold: string;
        active: boolean;
        created_at: Date;
      }>(
        `UPDATE alert_rules
         SET active = FALSE
         WHERE id = $1 AND user_id = $2
         RETURNING id, user_id, symbol, condition, threshold, active, created_at`,
        [alertId, userId]
      )
    : await db.query<{
        id: string;
        user_id: string;
        symbol: string;
        condition: AlertRule["condition"];
        threshold: string;
        active: boolean;
        created_at: Date;
      }>(
        `UPDATE alert_rules
         SET active = FALSE
         WHERE id = $1
         RETURNING id, user_id, symbol, condition, threshold, active, created_at`,
        [alertId]
      );
  const row = result.rows[0];
  return row ? mapAlertRule(row) : null;
}

export async function listAlertTriggers(
  db: DbPool | DbClient,
  options?: { symbol?: string; userId?: string; limit?: number }
): Promise<
  Array<{
    alertId: string;
    userId: string;
    symbol: string;
    condition: string;
    threshold: number;
    price: number;
    ts: string;
  }>
> {
  const limit = Math.min(Math.max(1, Math.floor(options?.limit ?? 50)), 200);
  const symbol = options?.symbol;
  const userId = options?.userId;

  let result;
  if (userId && symbol) {
    result = await db.query<{
      alert_id: string;
      user_id: string;
      symbol: string;
      condition: string;
      threshold: string;
      price: string;
      ts: Date;
    }>(
      `SELECT alert_id, user_id, symbol, condition, threshold, price, ts
       FROM alert_triggers
       WHERE user_id = $1 AND symbol = $2
       ORDER BY ts DESC
       LIMIT $3`,
      [userId, symbol, limit]
    );
  } else if (userId) {
    result = await db.query<{
      alert_id: string;
      user_id: string;
      symbol: string;
      condition: string;
      threshold: string;
      price: string;
      ts: Date;
    }>(
      `SELECT alert_id, user_id, symbol, condition, threshold, price, ts
       FROM alert_triggers
       WHERE user_id = $1
       ORDER BY ts DESC
       LIMIT $2`,
      [userId, limit]
    );
  } else if (symbol) {
    result = await db.query<{
      alert_id: string;
      user_id: string;
      symbol: string;
      condition: string;
      threshold: string;
      price: string;
      ts: Date;
    }>(
      `SELECT alert_id, user_id, symbol, condition, threshold, price, ts
       FROM alert_triggers
       WHERE symbol = $1
       ORDER BY ts DESC
       LIMIT $2`,
      [symbol, limit]
    );
  } else {
    result = await db.query<{
      alert_id: string;
      user_id: string;
      symbol: string;
      condition: string;
      threshold: string;
      price: string;
      ts: Date;
    }>(
      `SELECT alert_id, user_id, symbol, condition, threshold, price, ts
       FROM alert_triggers
       ORDER BY ts DESC
       LIMIT $1`,
      [limit]
    );
  }

  return result.rows.map((row) => ({
    alertId: row.alert_id,
    userId: row.user_id,
    symbol: row.symbol,
    condition: row.condition,
    threshold: Number(row.threshold),
    price: Number(row.price),
    ts: row.ts.toISOString(),
  }));
}

/**
 * Insert trigger; returns false if this (alert_id, ts) was already recorded
 * (retry / redelivery safe).
 */
export async function insertAlertTrigger(
  db: DbPool | DbClient,
  trigger: {
    alertId: string;
    userId: string;
    symbol: string;
    condition: string;
    threshold: number;
    price: number;
    ts: string;
  }
): Promise<boolean> {
  const result = await db.query(
    `INSERT INTO alert_triggers (alert_id, user_id, symbol, condition, threshold, price, ts)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (alert_id, ts) DO NOTHING`,
    [
      trigger.alertId,
      trigger.userId,
      trigger.symbol,
      trigger.condition,
      trigger.threshold,
      trigger.price,
      trigger.ts,
    ]
  );
  return (result.rowCount ?? 0) > 0;
}
