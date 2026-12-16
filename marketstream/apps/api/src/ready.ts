import { checkPostgres, type DbPool } from "@marketstream/database";
import { checkKafka } from "@marketstream/kafka";
import { checkRedis, type RedisClient } from "@marketstream/redis";
import {
  checkPlatformReady,
  parsePlatformReadyUrls,
  runReadinessChecks,
  type PlatformReadinessReport,
  type ReadinessProbe,
  type ReadinessReport,
} from "@marketstream/shared";

export function buildApiProbes(options: {
  db: DbPool;
  redis: RedisClient;
  kafkaBrokers: string[];
}): ReadinessProbe[] {
  return [
    { name: "postgres", check: () => checkPostgres(options.db) },
    { name: "redis", check: () => checkRedis(options.redis) },
    {
      name: "kafka",
      check: () =>
        checkKafka({
          brokers: options.kafkaBrokers,
          clientId: "marketstream-api-ready",
        }),
    },
  ];
}

export function checkApiReady(options: {
  db: DbPool;
  redis: RedisClient;
  kafkaBrokers: string[];
}): Promise<ReadinessReport> {
  return runReadinessChecks("api", buildApiProbes(options));
}

export async function checkPlatformGatewayReady(
  platformReadyUrls: string
): Promise<PlatformReadinessReport> {
  const targets = parsePlatformReadyUrls(platformReadyUrls);
  if (targets.length === 0) {
    return {
      ok: false,
      service: "platform",
      checkedAt: new Date().toISOString(),
      dependencies: [
        {
          name: "config",
          url: "",
          ok: false,
          latencyMs: 0,
          error: "PLATFORM_READY_URLS is empty",
        },
      ],
    };
  }
  return checkPlatformReady(targets);
}
