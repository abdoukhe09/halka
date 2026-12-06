# Halka

Halka is an audio-only space for Muslim students to practise Quran recitation,
memorise and revise, and read Islamic books together. The MVP has an Arabic-only
interface. **Video and camera features are intentionally excluded.**

## Phase 1: authentication and rooms

Implemented:

- Username and self-declared gender registration, with device-bound refresh
  sessions and short-lived JWT access tokens.
- Public room creation and a gender-filtered room list with live/upcoming tabs
  and room-type filters.
- A gender-aware Arabic interface: calm blue for male accounts and refined
  purple for female accounts. The selected palette carries across registration,
  room browsing, and room creation.
- PostgreSQL migrations, a Go API, and a local API/PostgreSQL Compose setup.

## Phase 2: live audio rooms

Implemented:

- Microphone-only LiveKit access tokens; listeners cannot publish and the API
  restricts allowed publish sources to the microphone.
- Host, co-host, reader, and listener roles; hand raising, host mic handoff,
  mute-all, participant removal, and end-room controls.
- Live connection/quality indication, mono speech capture, DTX/RED, echo
  cancellation, gentle recitation processing, and Arabic room UI.
- Expo native plugins and microphone/audio permissions only. Android camera
  permission is explicitly blocked; no iOS camera purpose string is present.
- A separate Linux media-VPS Compose stack for LiveKit and Redis. The API
  Compose stack does not run media services.

Chat, image sharing, recording/Egress, scheduling, reports/bans, and full
Android foreground-service handling remain later-phase work. Review this phase
before proceeding.

## Run locally

Prerequisites: Go 1.26.8+, Node.js 22.22+, npm, and Docker Compose.

1. Start the API and PostgreSQL:

   ```powershell
   cd deploy
   Copy-Item .env.example .env
   # Set POSTGRES_PASSWORD to a long hex-only random value and JWT_SECRET to
   # an independent random value of at least 32 characters. The API starts
   # without LiveKit credentials, but joining audio rooms stays disabled.
   docker compose up --build
   ```

2. In another terminal, install and start the Expo development build:

   ```powershell
   cd mobile
   npm install
   $env:EXPO_PUBLIC_API_URL = "http://<your-computer-LAN-IP>:8080"
   npx expo run:android
   ```

   Use `http://10.0.2.2:8080` for an Android emulator. A physical phone needs
   your computer's reachable LAN address. For production, set this to an
   HTTPS API URL; do not expose the local development API on a public network.

3. Configure and start LiveKit on a separate Linux VPS, then set the four
   `LIVEKIT_*` values in `deploy/.env` and restart the API. Follow
   [the media VPS guide](deploy/media/README.md).

4. Check API readiness at `http://localhost:8080/healthz`.

The app is configured for a native Expo development build (`expo-dev-client`),
not Expo Go. The API reads `DATABASE_URL` and `JWT_SECRET` from its environment;
see [api/.env.example](api/.env.example) and [deploy/.env.example](deploy/.env.example).

## Publish and deploy

The root [render.yaml](render.yaml) is a Render Blueprint for the Go API and
PostgreSQL in Frankfurt. Connect this GitHub repository to Render and deploy it
as a Blueprint. The included `free` plans are for a temporary preview only:
Render's free API can spin down when idle, and its free PostgreSQL database
expires after 30 days. Choose paid plans before relying on this for persistent
users or real sessions; check current pricing in Render before provisioning.

After deployment, set `LIVEKIT_API_URL`, `LIVEKIT_WS_URL`, `LIVEKIT_API_KEY`,
and `LIVEKIT_API_SECRET` in the Render API service environment to enable audio
rooms. Keep LiveKit on the separate VPS described above; do not run it on
Render's free web service.

The mobile app is built separately with Expo Application Services (EAS). In
`mobile`, log in with your Expo account, link the project with
`npx eas-cli@latest build:configure`, and add `EXPO_PUBLIC_API_URL` to the EAS
`preview` environment before the preview build (and the `production`
environment before a production build). For example:

```powershell
npx eas-cli@latest env:set --name EXPO_PUBLIC_API_URL --value https://halka-9rso.onrender.com --environment preview --visibility plaintext
```

Use
`npx eas-cli@latest build --platform android --profile preview` for an
installable preview APK, or the `production` profile for a Play Store AAB.
The Expo account must own or have access to the app's EAS project; no project
ID or signing credentials are committed here.

## Privacy and MVP limitations

Gender is self-declared in this MVP. It is not identity-verified; server-side
room filtering enforces the declared value, not a person's identity. Future
verification options could include a trusted community referral or a
privacy-preserving review by trained moderators. Any such option should be
optional, proportionate, and reviewed for privacy and discrimination risks
before launch.

Registration does not request email or phone. The user schema leaves nullable
email and phone fields available for future verified contact methods. Account
deletion and the full privacy/terms experience are planned for a later phase.

The app requests no camera permission and contains no video/camera functionality.
The live-media phase will add microphone-only permission and publishing.

## Deployment and architecture

The stateless Go API can run on Replit or in a container; PostgreSQL stores
accounts and room metadata. LiveKit and its Redis are deployed on a **separate
media VPS**, never inside Replit. Its TURN/TLS setup, ports, and scaling notes
are in [deploy/media/README.md](deploy/media/README.md). Live audio requires
public API HTTPS and LiveKit WSS URLs; do not expose development HTTP services
to the public internet.

See [TECHNICAL_DECISIONS.md](TECHNICAL_DECISIONS.md) for trade-offs and resource
impact.
