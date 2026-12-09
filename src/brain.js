import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { saveBooking } from "./store.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const business = JSON.parse(readFileSync(join(root, "business.json"), "utf8"));

const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

function formatPrice(idr) {
  return "Rp" + idr.toLocaleString("id-ID");
}

export function systemPrompt() {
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

export class CallBrain {
  constructor(callerPhone) {
    this.callerPhone = callerPhone || "";
    this.history = [];
  }

  async reply(userText) {
    this.history.push({ role: "user", parts: [{ text: userText }] });
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      const fallback =
        "Maaf, sistem kami sedang belum terhubung. Silakan coba lagi nanti. Sorry, our system is not connected yet, please try again later.";
      this.history.push({ role: "model", parts: [{ text: fallback }] });
      return fallback;
    }

    for (let hop = 0; hop < 3; hop++) {
      let res = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        res = await fetch(GEMINI_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt() }] },
            contents: this.history,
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
      this.history.push({ role: "model", parts });

      const call = parts.find((p) => p.functionCall)?.functionCall;
      if (call?.name === "save_booking") {
        const args = call.args || {};
        const record = await saveBooking({
          customerName: args.customerName || "",
          service: args.service || "",
          dateTime: args.dateTime || "",
          barber: args.barber || "any",
          callerPhone: args.callerPhone || this.callerPhone,
          note: args.note || "",
        });
        this.history.push({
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
}
