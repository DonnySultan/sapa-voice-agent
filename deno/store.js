// Booking storage for the Deno Deploy version — backed by Deno KV,
// which persists across restarts (the Node version uses a local JSON file).

let kvPromise = null;
function kv() {
  if (!kvPromise) kvPromise = Deno.openKv();
  return kvPromise;
}

export async function saveBooking(booking) {
  const store = await kv();
  const record = {
    id: `BK-${Date.now().toString(36).toUpperCase()}`,
    createdAt: new Date().toISOString(),
    ...booking,
  };
  // Keyed by creation time so a prefix list comes out chronologically.
  await store.set(["bookings", record.createdAt, record.id], record);
  return record;
}

export async function listBookings() {
  const store = await kv();
  const out = [];
  for await (const entry of store.list({ prefix: ["bookings"] })) {
    out.push(entry.value);
  }
  return out.reverse();
}
