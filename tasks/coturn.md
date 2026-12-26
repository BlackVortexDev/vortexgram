# coturn setup for VortexGram (calls + Spaces)

VortexGram reads TURN settings from environment variables and merges them into
`CALLS_ICE_SERVERS` for both `/api/calls/config` (LiveKit / SFU) and the WebRTC
mesh used by Spaces.

## 1. Install coturn

On Ubuntu/Debian:

```bash
sudo apt-get update
sudo apt-get install -y coturn
```

Enable the daemon (`/etc/default/coturn`):

```ini
TURNSERVER_ENABLED=1
```

## 2. Minimal `/etc/turnserver.conf`

```ini
listening-port=3478
tls-listening-port=5349
fingerprint
lt-cred-mech
realm=vortexgram
user=vortex:change-me
# Public IP of the server (required behind NAT / cloud firewalls)
external-ip=203.0.113.10
min-port=49160
max-port=49200
no-cli
no-multicast-peers
# TLS (optional but recommended for turns:)
# cert=/etc/letsencrypt/live/turn.example.com/fullchain.pem
# pkey=/etc/letsencrypt/live/turn.example.com/privkey.pem
```

Open UDP/TCP `3478` and TLS `5349` (plus the relay UDP range `49160-49200`)
in the host firewall and the cloud security group.

```bash
sudo systemctl restart coturn
```

## 3. Configure Render / server environment

```env
TURN_URL=turn:turn.example.com:3478,turns:turn.example.com:5349
TURN_USER=vortex
TURN_PASS=change-me
# Optional: force relay-only (useful for testing TURN, burdens the relay)
CALLS_FORCE_RELAY=0
```

Notes:
- `TURN_URL` accepts one URL or a comma-separated list; only `turn:` / `turns:`
  entries are accepted.
- `TURN_USER` and `TURN_PASS` are only added when both are non-empty.
- If `CALLS_ICE_SERVERS` already contains a TURN entry, the automatic
  `TURN_URL` entry is skipped to avoid duplicates.
- Keep TURN credentials out of the repository; configure them only in the
  deployment dashboard.

## 4. Verify

1. Restart the server and check `GET /api/calls/config`: `iceServers` should
   contain the TURN URL(s) and `forceRelay` should match `CALLS_FORCE_RELAY`.
2. Use <https://webrtc.github.io/samples/src/content/peerconnection/trickle-ice/>
   with the same TURN URL and credentials and confirm a `relay` candidate.
3. Optionally set `CALLS_FORCE_RELAY=1` temporarily and start a call/Spaces
   room from two networks to prove relay media works.

Live TURN/LiveKit network paths are not exercised by the automated tests (no
real credentials/relay in CI); the config parsing, caps and client wiring are
covered by the Stage 15 test suite.
