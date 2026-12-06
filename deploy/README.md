# Local API deployment (phase 1)

This Compose project runs only the Go API and PostgreSQL. It deliberately does
not start LiveKit, TURN, or Redis: the audio media service belongs on a separate
media VPS and is introduced in phase 2.

Copy `.env.example` to `.env`, replace both secrets, and start the services:

```powershell
Copy-Item .env.example .env
docker compose up --build -d
docker compose logs -f api
```

`POSTGRES_PASSWORD` is embedded in a PostgreSQL URL by Compose, so use a
cryptographically random, hex-only value. `JWT_SECRET` must be a separate
random value of at least 32 characters. Keep `.env` private and never commit it.

The API listens on port 8080 for local development. In production, put it behind
an HTTPS reverse proxy and restrict direct access to the container port. The
database port is not published to the host. Persistent room/account data is
stored in the `postgres_data` Docker volume.

Before deploying LiveKit, the later media setup guide will document UDP media
ports, TURN/TLS on 443, Redis-backed multi-node scaling, and the independent
media-server environment configuration.
