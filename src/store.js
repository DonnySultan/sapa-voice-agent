import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dataDir = join(dirname(fileURLToPath(import.meta.url)), "..", "data");
const bookingsFile = join(dataDir, "bookings.json");

function load() {
  if (!existsSync(bookingsFile)) return [];
  try {
    return JSON.parse(readFileSync(bookingsFile, "utf8"));
  } catch {
    return [];
  }
}

function persist(bookings) {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(bookingsFile, JSON.stringify(bookings, null, 2));
}

export function saveBooking(booking) {
  const bookings = load();
  const record = {
    id: `BK-${Date.now().toString(36).toUpperCase()}`,
    createdAt: new Date().toISOString(),
    ...booking,
  };
  bookings.push(record);
  persist(bookings);
  return record;
}

export function listBookings() {
  return load().slice().reverse();
}
