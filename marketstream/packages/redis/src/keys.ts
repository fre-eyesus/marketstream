export const RedisKeys = {
  lastTick: (symbol: string) => `tick:last:${symbol}`,
  lastBar: (symbol: string, interval: string) =>
    `bar:last:${symbol}:${interval}`,
  openBar: (symbol: string, interval: string) =>
    `bar:open:${symbol}:${interval}`,
  openBarIndex: () => "bar:open:index",
  instruments: () => "instruments:active",
  alertRules: () => "alerts:rules",
  alertRulesBySymbol: (symbol: string) => `alerts:rules:${symbol}`,
  alertLastPrice: (symbol: string) => `alert:last-price:${symbol}`,
  authSession: (token: string) => `auth:session:${token}`,
  authUserSessions: (userId: string) => `auth:user-sessions:${userId}`,
} as const;

export const RedisChannels = {
  ticks: "channel:ticks",
  bars: "channel:bars",
  alerts: "channel:alerts",
} as const;
