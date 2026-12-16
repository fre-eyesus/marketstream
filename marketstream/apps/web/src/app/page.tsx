import { MarketDashboard } from "@/components/MarketDashboard";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
const WS_URL = process.env.NEXT_PUBLIC_WS_URL ?? "ws://localhost:3002";
const INGESTION_URL =
  process.env.NEXT_PUBLIC_INGESTION_URL ?? "http://localhost:3003";
const GRAFANA_URL =
  process.env.NEXT_PUBLIC_GRAFANA_URL ?? "http://localhost:3005";
const ALERTMANAGER_URL =
  process.env.NEXT_PUBLIC_ALERTMANAGER_URL ?? "http://localhost:9093";
const PROMETHEUS_UI_URL =
  process.env.NEXT_PUBLIC_PROMETHEUS_URL ?? "http://localhost:9090";

async function getInstruments() {
  try {
    const res = await fetch(`${API_URL}/instruments`, {
      next: { revalidate: 10 },
    });
    if (!res.ok) return [];
    return (await res.json()) as Array<{
      symbol: string;
      name: string;
      exchange: string;
    }>;
  } catch {
    return [];
  }
}

export default async function HomePage() {
  const instruments = await getInstruments();

  return (
    <main>
      <section className="hero">
        <div className="brand">MarketStream</div>
        <p className="lede">
          Live ticks and one-second bars streamed through Kafka, Redis, and
          TimescaleDB.
        </p>
      </section>
      <MarketDashboard
        instruments={instruments}
        apiUrl={API_URL}
        wsUrl={WS_URL}
        ingestionUrl={INGESTION_URL}
        grafanaUrl={GRAFANA_URL}
        alertmanagerUrl={ALERTMANAGER_URL}
        prometheusUrl={PROMETHEUS_UI_URL}
      />
    </main>
  );
}
