# Sapa — AI Phone Receptionist for Small Businesses

**Sapa** answers a real phone number for a small business, talks with callers in
**Indonesian or English**, answers questions about services, prices and opening
hours, and **takes bookings that show up on a live dashboard**.

Built for the **Twilio Voice AI Hackathon** (Devpost), Track 1: The Voice AI Agent.

- Voice transport: **Twilio ConversationRelay** (real-time speech, interruption handling)
- Brain: **Google Gemini** (`gemini-3.5-flash-lite`) with function calling
- The business profile (name, services, prices, hours, barbers) is one JSON file,
  `business.json`, so any small business can adopt Sapa by editing one file.

## Why

Millions of Indonesian small businesses (barbershops, salons, clinics, workshops)
miss calls while their hands are busy, and lose the booking. Sapa picks up every
call, in the caller's own language, and turns it into a confirmed booking.

## Architecture

```
Caller ── PSTN ──> Twilio phone number
                      │  TwiML <ConversationRelay>
                      ▼
                 WebSocket /relay  ──>  src/server.js
                      │                    │ utterance text
                      │                    ▼
                      │               src/brain.js ──> Gemini API
                      │                    │ save_booking tool call
                      ▼                    ▼
                 Speech to caller      src/store.js ──> data/bookings.json
                                                     └─> GET / dashboard
```

## Run locally

```bash
npm install
cp .env.example .env   # fill in GEMINI_API_KEY (and PUBLIC_HOST when deployed)
npm start
```

Expose the server (e.g. `ngrok http 3000`), set `PUBLIC_HOST` to the public
hostname, then point your Twilio number's voice webhook at
`https://<host>/voice` (POST).

## Configuration

| Variable | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Google AI Studio API key (free tier works) |
| `GEMINI_MODEL` | Optional, defaults to `gemini-3.5-flash-lite` |
| `PUBLIC_HOST` | Public hostname used in the ConversationRelay WebSocket URL |
| `PORT` | Optional, defaults to `3000` |

## Status

Hackathon build in progress. MIT licensed.
