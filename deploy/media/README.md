# LiveKit media VPS

Run this stack on a **separate Linux VPS**, not in Replit and not in the API
Compose project. The example uses LiveKit's embedded TURN service and a local
Redis instance for node coordination.

## Configure and start

1. Copy `deploy/media/.env.example` to `.env`. Set a long random Redis password
   and pin `LIVEKIT_IMAGE` to a tested LiveKit server release before production.
2. Copy `livekit.yaml.example` to `livekit.yaml`. Replace the API key and
   secret with independently generated values. Set `turn.domain` to the TURN
   DNS name and ensure `cert_file` and `key_file` point to a trusted TLS
   certificate for that name.
3. Put the certificate and key at `certs/fullchain.pem` and
   `certs/privkey.pem`. Keep `.env`, `livekit.yaml`, and certificate files
   private and out of version control.
4. Open the required firewall ports, then start:

   ```sh
   docker compose up -d
   ```

The Compose file uses host networking for predictable WebRTC ports. It is
intended for a Linux host. Redis binds only to localhost; do not expose port
6379 publicly.

## DNS, TLS, and API configuration

Point `livekit.example.com` (or your chosen name) to the media VPS and terminate
HTTPS/WSS on TCP 443 using a trusted certificate. Proxy signaling to LiveKit
TCP 7880. The API needs to reach LiveKit's HTTP API at TCP 7880; allow that
traffic only from the API host where possible. Set the API's
`LIVEKIT_API_URL`, `LIVEKIT_WS_URL`, `LIVEKIT_API_KEY`, and
`LIVEKIT_API_SECRET` to the corresponding HTTPS/WSS URLs and credentials.

The embedded TURN/TLS server listens directly on TCP 443 in this example, so
it cannot share that same address/port with an ordinary HTTPS proxy. Either
use a layer-4 TLS pass-through load balancer that routes the LiveKit signaling
and TURN traffic correctly, or choose separate public IPs for TURN and HTTPS.
Set `turn.domain` and the certificate to the TURN address. This is a network
topology decision; verify it with clients behind restrictive networks before
launching.

## Firewall ports

Open only the ports used by the configured deployment:

- TCP 443 for TURN/TLS. LiveKit signaling also needs HTTPS/WSS on TCP 443 via
  the TLS proxy/load balancer.
- UDP 50000-60000 for ICE/WebRTC media, as configured in `rtc`.
- TCP 7881 for ICE/TCP fallback.
- UDP 3478 for embedded TURN/UDP.
- TCP 7880 for the API-to-LiveKit control API and the proxy upstream; restrict
  inbound access to the API/proxy where practical.

Do not open the Redis port to the public internet. If the VPS provider blocks
the UDP range, choose a provider and firewall policy that supports it; TURN
relay can increase bandwidth use substantially.

## Horizontal scaling

For multiple LiveKit nodes, use one shared, private Redis service reachable
from every node and point all node configs at it. Do not reuse the example's
localhost Redis address across separate servers. Place the nodes behind
LiveKit-compatible signaling and layer-4 TURN load balancing, preserve the
configured UDP media reachability, and monitor CPU, network throughput, and
packet loss. The API's `LIVEKIT_API_URL` may target a control-plane load
balancer; the SDK's WSS endpoint must route participants to the correct
LiveKit deployment.

This MVP does not deploy Egress or enable recording. Recording requires a
separately sized Egress worker and object-storage configuration in a later
phase.
