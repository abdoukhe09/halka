# Technical decisions — phases 1 and 2

- **Expo / React Native / TypeScript / Hermes:** one native mobile codebase with
  a development-build workflow. Expo Go is unsupported because LiveKit WebRTC
  requires native modules. Arabic labels and RTL layout avoid shipping unused
  translations and language assets.
- **Gender-based theme:** gender selects the same UI flow with an accessible,
  calm blue palette for male accounts and a refined purple palette for female
  accounts. Neutral surfaces preserve text contrast.
- **Go `net/http` + PostgreSQL (`pgx`):** the standard HTTP mux keeps the API
  small; PostgreSQL stores accounts, rooms, participant roles, and hand state.
  The service is stateless and can be deployed independently of media.
- **Short-lived JWT + rotating opaque refresh token:** API access expires after
  15 minutes. A hashed refresh token is bound to the app's generated device
  identifier and rotated on use. Device binding is not hardware attestation.
- **Server-side gender and role checks:** room visibility is filtered by the
  signed gender claim and checked again at join. LiveKit tokens are minted only
  by the API, use microphone-only publish sources, and deny publishing unless
  the participant is the active reader.
- **LiveKit on a separate VPS:** LiveKit provides an SFU for audio forwarding
  rather than mixing streams on the API. Its Redis-backed deployment can be
  scaled separately. Recording/Egress is intentionally not enabled in this
  phase.
- **Audio capture defaults:** a mono speech preset, DTX, RED, echo cancellation,
  and optional gentler noise processing favor low bandwidth and recitation
  quality. Runtime support for individual Opus controls can vary by native
  WebRTC version and device.

## Resource, privacy, and deployment notes

Room lists are small JSON responses. LiveKit forwards audio without storing it;
the app does not download images or keep a media connection open while browsing.
No video capture is used. The Android camera permission is blocked from the
merged manifest, and iOS `NSCameraUsageDescription` is removed after applying
the WebRTC plugin. The native WebRTC layer retains its required audio, network,
and Bluetooth permissions.

For production, serve the API over HTTPS and LiveKit over WSS, protect all
secrets, and use the separate media deployment guide. TURN/TLS on TCP 443 and
the configured UDP ICE range improve connectivity through restrictive
networks, at the cost of relay bandwidth. A single LiveKit node is the starting
point; shared Redis and a suitable layer-4 load balancer are required when
adding nodes.

Android foreground-service notification handling, reliable background capture
on all OS versions, chat, image sharing, recordings/Egress, scheduling,
moderation, and final native binary-size optimization remain later-phase work.
This phase is a working audio-room foundation, not a production-readiness
claim.
