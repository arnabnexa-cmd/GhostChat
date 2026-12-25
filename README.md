# GhostChat starter (prototype)

A privacy-first QR chat prototype. It is **not production-ready** and has not undergone a security audit.

## Features in this starter
- No signup, email, phone number, or profile.
- One host creates a random invitation QR.
- A guest requests access; the host must approve.
- Two-person temporary text chat.
- Browser-side AES-GCM encryption; the encryption key is in the URL fragment (`#k=...`), which is not sent in HTTP requests.
- Photos are encrypted in the browser and relayed without server-side storage. The receiving UI offers a view-once action.
- In-memory rooms; server restart destroys rooms; 30-minute maximum room lifetime.
- Basic owner dashboard, security event log, emergency stop and resume.

## Important limitations
- A browser cannot guarantee screenshot/screen-recording prevention. A recipient can use another device to photograph the screen or copy content.
- A photo can be captured after opening. "View once" is a user-interface and session behavior, not DRM.
- A tab close/back event is not guaranteed to reach the server. Disconnect detection plus expiry are fallbacks; a server restart clears all rooms.
- This prototype does not provide independently audited forward secrecy, device identity, abuse reporting, rate limiting at the edge, robust denial-of-service protection, or durable alert delivery.
- The server keeps no message/photo database, but the hosting provider may retain operational logs and network metadata. Do not promise zero metadata.
- A shared QR can be forwarded. Host approval helps, but the host cannot know the guest's real-world identity.
- Do not use this for highly sensitive conversations until it has been professionally security-reviewed.

## Run locally
1. Install Node.js 20 or newer.
2. In this folder run `npm install`.
3. Set a strong owner PIN in the environment:
   - macOS/Linux: `OWNER_PIN='a-long-random-secret' npm start`
   - Windows PowerShell: `$env:OWNER_PIN='a-long-random-secret'; npm start`
4. Open `http://localhost:3000`.

Camera scanning and clipboard features generally require HTTPS or localhost.

## Deploy
Deploy as a Node web service on a host that supports WebSockets. Set:
- `NODE_VERSION` = `20` (if supported by host)
- `OWNER_PIN` = a long random secret stored as a private environment variable
- Start command = `npm start`

Use HTTPS. Do not put `OWNER_PIN` in frontend files, source control, screenshots, or chat messages.

## Before public launch
A security engineer should review authentication of socket events, rate limits, room lifecycle, CSP, dependency supply chain, abuse controls, alert delivery, logging, and encryption protocol. Add a documented retention policy and privacy notice. Avoid advertising "unhackable", "zero data", or guaranteed screenshot blocking.
