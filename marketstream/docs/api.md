# HTTP API

Base URL: `http://localhost:3001`

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Liveness |
| GET | `/instruments` | Active instruments |
| GET | `/users` | Users |
| GET | `/alerts` | Active alert rules (`?all=1` includes disabled) |
| POST | `/alerts` | Create alert `{ symbol, condition, threshold, userId? }` |
| DELETE | `/alerts/:id` | Soft-disable an alert rule |
| GET | `/alerts/triggers?symbol=&limit=` | Recent fired alerts (limit 1–200) |
| GET | `/bars/:symbol?interval=1s&limit=100` | Recent bars (`interval` ∈ 1s,1m,5m,1h; limit 1–500) |
| GET | `/ticks/last/:symbol` | Last tick from Redis |

Ingestion (`http://localhost:3003`):

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Liveness |
| POST | `/ticks` | Accept a tick JSON body |
