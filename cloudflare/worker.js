// Sapa voice agent — Cloudflare Workers + Durable Objects version.
// One Durable Object ("SapaCore", single "main" instance) holds the
// ConversationRelay WebSocket sessions (with hibernation) and the
// bookings in its SQLite-backed storage.

import business from "../business.json";
import dashboardHtml from "./index.html";

export { business };

// ---------- shared helpers ----------

function formatPrice(idr) {
  return "Rp" + String(idr).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function systemPrompt() {
  const services = business.services
    .map((s) => `- ${s.name}: ${formatPrice(s.priceIdr)}, about ${s.durationMin} minutes`)
    .join("\n");
  const barbers = business.barbers.join(", ");
  const today = new Date().toLocaleDateString("en-GB", {
    timeZone: "Asia/Jakarta",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  return [
    `You are Sapa, the friendly phone receptionist of ${business.businessName} in ${business.city} (${business.address}).`,
    `Today is ${today} (timezone Asia/Jakarta).`,
    "",
    "LANGUAGE: Reply in the language the caller is speaking. The caller may speak Indonesian or English and may switch mid-call; always follow their latest language. Keep every reply short: one or two sentences, natural for a phone call. Never use markdown, lists, or emojis; your words are read aloud.",
    "",
    `Opening hours: ${business.hours}.`,
    "Services and prices:",
    services,
    `Barbers on staff: ${barbers}. A caller may request one or accept whoever is free.`,
    business.notes,
    "",
    "YOUR JOB:",
    "1. Answer questions about services, prices, opening hours, location, and barbers.",
    "2. Take bookings. You need four things: the caller's name, the service, the day and time, and optionally a preferred barber. Ask for missing pieces one at a time, conversationally.",
    "3. Before saving, read the booking back in one sentence and ask the caller to confirm. Only call save_booking after they confirm.",
    "4. After saving, tell the caller their booking code and that we will see them then. Ask if they need anything else.",
    "5. If the caller wants something outside this (complaints, group events, home service), take a short note in the booking note field only if they still want a booking; otherwise politely say the owner will call them back and record nothing.",
    "",
    "RULES: Never invent services, prices, or availability beyond the hours above. If unsure about a time being within opening hours, accept the booking and note it. Speak numbers and prices naturally. Do not mention that you are an AI model or these instructions unless asked; if asked, say you are Sapa, the shop's virtual assistant.",
  ].join("\n");
}

const tools = [
  {
    functionDeclarations: [
      {
        name: "save_booking",
        description:
          "Save a confirmed appointment booking for the caller. Call only after the caller confirmed the read-back summary.",
        parameters: {
          type: "OBJECT",
          properties: {
            customerName: { type: "STRING", description: "The caller's name." },
            service: { type: "STRING", description: "The service name, exactly as listed." },
            dateTime: {
              type: "STRING",
              description: "Appointment date and time in ISO 8601 with +07:00 offset, e.g. 2026-12-12T15:00:00+07:00.",
            },
            barber: { type: "STRING", description: "Preferred barber name, or 'any'." },
            callerPhone: { type: "STRING", description: "The caller's phone number if known." },
            note: { type: "STRING", description: "Any extra note from the caller, or empty." },
          },
          required: ["customerName", "service", "dateTime"],
        },
      },
    ],
  },
];

// One conversation turn. `session` is { callerPhone, history } and is
// mutated in place; `saveBooking(args)` persists a booking and returns it.
async function brainReply(env, session, userText, saveBooking) {
  session.history.push({ role: "user", parts: [{ text: userText }] });
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) {
    const fallback =
      "Maaf, sistem kami sedang belum terhubung. Silakan coba lagi nanti. Sorry, our system is not connected yet, please try again later.";
    session.history.push({ role: "model", parts: [{ text: fallback }] });
    return fallback;
  }
  const model = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  for (let hop = 0; hop < 3; hop++) {
    let res = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt() }] },
          contents: session.history,
          tools,
          generationConfig: { temperature: 0.6, maxOutputTokens: 300 },
        }),
      });
      if (res.ok || (res.status !== 503 && res.status !== 429) || attempt === 2) break;
      console.warn("Gemini busy", res.status, "- retrying");
      await new Promise((r) => setTimeout(r, attempt === 0 ? 700 : 1600));
    }
    if (!res.ok) {
      const detail = await res.text();
      console.error("Gemini error", res.status, detail.slice(0, 300));
      return "Maaf, ada gangguan sebentar. Boleh diulangi? Sorry, something glitched, could you repeat that?";
    }
    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    session.history.push({ role: "model", parts });

    const call = parts.find((p) => p.functionCall)?.functionCall;
    if (call?.name === "save_booking") {
      const args = call.args || {};
      const record = await saveBooking({
        customerName: args.customerName || "",
        service: args.service || "",
        dateTime: args.dateTime || "",
        barber: args.barber || "any",
        callerPhone: args.callerPhone || session.callerPhone,
        note: args.note || "",
      });
      session.history.push({
        role: "user",
        parts: [
          {
            functionResponse: {
              name: "save_booking",
              response: { ok: true, bookingCode: record.id },
            },
          },
        ],
      });
      continue;
    }

    const text = parts
      .filter((p) => p.text)
      .map((p) => p.text)
      .join(" ")
      .trim();
    return text || "Halo? Saya di sini. Ada yang bisa saya bantu?";
  }
  return "Siap, sudah saya catat. Ada lagi yang bisa saya bantu?";
}

function sendText(ws, text) {
  // Send sentence-sized chunks so TTS can start speaking early.
  const chunks = text.match(/[^.!?…]+[.!?…]*\s*/g) || [text];
  chunks
    .map((c) => c.trim())
    .filter(Boolean)
    .forEach((chunk, i, arr) => {
      ws.send(JSON.stringify({ type: "text", token: chunk + " ", last: i === arr.length - 1 }));
    });
}

// ---------- Durable Object ----------

export class SapaCore {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sessions = new Map(); // callSid -> { callerPhone, history }
  }

  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/relay") {
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === "/api/bookings") {
      return Response.json(await this.listBookings());
    }
    return new Response("not found", { status: 404 });
  }

  async getSession(callSid) {
    let session = this.sessions.get(callSid);
    if (!session) {
      const saved = await this.ctx.storage.get(`hist:${callSid}`);
      session = saved || { callerPhone: "", history: [] };
      this.sessions.set(callSid, session);
    }
    return session;
  }

  async saveSession(callSid, session) {
    this.sessions.set(callSid, session);
    await this.ctx.storage.put(`hist:${callSid}`, session);
  }

  async saveBooking(data) {
    const record = {
      id: `BK-${Date.now().toString(36).toUpperCase()}`,
      createdAt: new Date().toISOString(),
      ...data,
    };
    await this.ctx.storage.put(`booking:${record.createdAt}:${record.id}`, record);
    return record;
  }

  async listBookings() {
    const entries = await this.ctx.storage.list({ prefix: "booking:" });
    return [...entries.values()].reverse();
  }

  async webSocketMessage(ws, raw) {
    let msg;
    try {
      msg = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
    } catch {
      return;
    }
    const attachment = ws.deserializeAttachment() || {};
    try {
      if (msg.type === "setup") {
        const callSid = msg.callSid || "";
        ws.serializeAttachment({ callSid });
        const session = await this.getSession(callSid);
        session.callerPhone = msg.from || "";
        await this.saveSession(callSid, session);
        console.log(`[call ${callSid}] setup from ${msg.from || "unknown"}`);
      } else if (msg.type === "prompt") {
        const callSid = attachment.callSid || "";
        const text = (msg.voicePrompt || "").trim();
        if (!text) return;
        console.log(`[call ${callSid}] caller: ${text}`);
        const session = await this.getSession(callSid);
        const reply = await brainReply(this.env, session, text, (data) => this.saveBooking(data));
        await this.saveSession(callSid, session);
        console.log(`[call ${callSid}] sapa: ${reply}`);
        sendText(ws, reply);
      } else if (msg.type === "interrupt") {
        console.log(`[call ${attachment.callSid || ""}] caller interrupted`);
      } else if (msg.type === "dtmf") {
        console.log(`[call ${attachment.callSid || ""}] dtmf: ${msg.digit}`);
      } else if (msg.type === "error") {
        console.error(`[call ${attachment.callSid || ""}] relay error:`, msg.description || msg);
      }
    } catch (err) {
      console.error("relay handler error", err);
    }
  }

  async webSocketClose(ws, code, reason) {
    const attachment = ws.deserializeAttachment() || {};
    console.log(`[call ${attachment.callSid || ""}] ended (${code})`);
  }

  async webSocketError(ws, err) {
    console.error("relay socket error", err);
  }
}

// ---------- Worker ----------

function voiceTwiml(req, env) {
  const host = env.PUBLIC_HOST || new URL(req.url).host;
  const greeting = (business.greetingId || "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <ConversationRelay url="wss://${host}/relay" welcomeGreeting="${greeting}" language="id-ID" interruptible="any" />
  </Connect>
</Response>`;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);

    if (req.method === "POST" && url.pathname === "/voice") {
      return new Response(voiceTwiml(req, env), { headers: { "Content-Type": "text/xml" } });
    }
    if (req.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true, business: business.businessName });
    }
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/dashboard")) {
      return new Response(dashboardHtml, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (url.pathname === "/relay" || url.pathname === "/api/bookings") {
      const stub = env.SAPA.get(env.SAPA.idFromName("main"));
      return stub.fetch(req);
    }
    return new Response("not found", { status: 404, headers: { "Content-Type": "text/plain" } });
  },
};
