import { getStore } from "@netlify/blobs";

const STORE_NAME = "porseni-smkn7-2026";
const STATE_KEY = "app-state";
const DEFAULT_PIN = "1234";
const DEFAULT_SUPER_PIN = "9999";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function stripPrivate(state) {
  if (!state) return null;
  const copy = JSON.parse(JSON.stringify(state));
  delete copy.pin;
  delete copy.superPin;
  delete copy.logs;
  return copy;
}

function resolveRole(pin, stored) {
  const superPin = (stored && stored.superPin) || DEFAULT_SUPER_PIN;
  const panitiaPin = (stored && stored.pin) || DEFAULT_PIN;
  if (pin && pin === superPin) return "super";
  if (pin && pin === panitiaPin) return "panitia";
  return null;
}

export default async (req) => {
  const store = getStore({ name: STORE_NAME, consistency: "strong" });

  try {
    if (req.method === "GET") {
      const stored = await store.get(STATE_KEY, { type: "json" });
      return json({ ok: true, state: stripPrivate(stored) });
    }

    if (req.method !== "POST") {
      return json({ ok: false, error: "Method not allowed" }, 405);
    }

    const body = await req.json();
    const { action, pin, actor, state: incoming, logAction, newPin, newSuperPin, registration } = body || {};
    const stored = await store.get(STATE_KEY, { type: "json" });

    const now = new Date();
    const pad = n => String(n).padStart(2, "0");
    // WITA = UTC+8
    const wita = new Date(now.getTime() + 8 * 60 * 60 * 1000);
    const timeStr = `${pad(wita.getUTCDate())}/${pad(wita.getUTCMonth() + 1)} ${pad(wita.getUTCHours())}:${pad(wita.getUTCMinutes())}:${pad(wita.getUTCSeconds())}`;

    // Pendaftaran peserta terbuka untuk umum tanpa PIN (hanya menambah ke registrations)
    if (action === "register") {
      if (!registration || !registration.lomba || !registration.kelas || !registration.nama) {
        return json({ ok: false, error: "Lomba, kelas, dan nama peserta wajib diisi." }, 400);
      }
      const next = stored ? { ...stored } : (incoming && incoming.sports ? { ...incoming } : { v: 4, events: [], sports: {}, others: {} });
      next.pin = (stored && stored.pin) || DEFAULT_PIN;
      next.superPin = (stored && stored.superPin) || DEFAULT_SUPER_PIN;
      if (!Array.isArray(next.registrations)) next.registrations = [];
      const rec = {
        id: "reg_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
        lomba: String(registration.lomba).trim().slice(0, 80),
        kelas: String(registration.kelas).trim().slice(0, 30),
        nama: String(registration.nama).trim().slice(0, 120),
        catatan: String(registration.catatan || "").trim().slice(0, 120),
        time: timeStr
      };
      next.registrations.unshift(rec);
      const logs = Array.isArray(next.logs) ? [...next.logs] : [];
      logs.unshift({
        time: timeStr,
        actor: rec.nama,
        role: "Pendaftar",
        action: `Mendaftar ${rec.lomba} (${rec.kelas})`
      });
      if (logs.length > 200) logs.length = 200;
      next.logs = logs;
      await store.setJSON(STATE_KEY, next);
      return json({ ok: true, registration: rec, state: stripPrivate(next) });
    }

    const role = resolveRole(pin, stored);

    if (!role) {
      return json({ ok: false, error: "PIN salah." }, 401);
    }

    const actorName = String(actor || (role === "super" ? "Super Admin" : "Panitia")).trim();

    const appendLog = (base, text) => {
      const logs = Array.isArray(base.logs) ? [...base.logs] : [];
      if (text) {
        logs.unshift({
          time: timeStr,
          actor: actorName,
          role: role === "super" ? "Super Admin" : "Panitia",
          action: text
        });
        if (logs.length > 200) logs.length = 200;
      }
      return logs;
    };

    if (action === "auth") {
      const next = stored ? { ...stored } : (incoming || {});
      next.pin = (stored && stored.pin) || DEFAULT_PIN;
      next.superPin = (stored && stored.superPin) || DEFAULT_SUPER_PIN;
      next.logs = appendLog(next, role === "super" ? "Masuk ke Mode Super Admin" : "Masuk ke Mode Panitia");
      if (stored || incoming) {
        await store.setJSON(STATE_KEY, next);
      }
      return json({
        ok: true,
        role,
        state: stripPrivate(next),
        logs: role === "super" ? next.logs : []
      });
    }

    if (action === "changePin") {
      if (!newPin || String(newPin).trim().length < 4) {
        return json({ ok: false, error: "PIN minimal 4 karakter." }, 400);
      }
      const next = stored ? { ...stored } : (incoming || {});
      const superPin = next.superPin || DEFAULT_SUPER_PIN;
      if (String(newPin).trim() === superPin) {
        return json({ ok: false, error: "PIN Panitia tidak boleh sama dengan PIN Super Admin." }, 400);
      }
      next.pin = String(newPin).trim();
      next.superPin = superPin;
      next.logs = appendLog(next, "Ubah PIN Panitia");
      await store.setJSON(STATE_KEY, next);
      return json({ ok: true, logs: role === "super" ? next.logs : [] });
    }

    if (action === "changeSuperPin") {
      if (role !== "super") return json({ ok: false, error: "Khusus Super Admin." }, 403);
      if (!newSuperPin || String(newSuperPin).trim().length < 4) {
        return json({ ok: false, error: "PIN minimal 4 karakter." }, 400);
      }
      const next = stored ? { ...stored } : (incoming || {});
      const panitiaPin = next.pin || DEFAULT_PIN;
      if (String(newSuperPin).trim() === panitiaPin) {
        return json({ ok: false, error: "PIN Super Admin tidak boleh sama dengan PIN Panitia." }, 400);
      }
      next.pin = panitiaPin;
      next.superPin = String(newSuperPin).trim();
      next.logs = appendLog(next, "Ubah PIN Super Admin");
      await store.setJSON(STATE_KEY, next);
      return json({ ok: true, logs: next.logs });
    }

    if (action === "clearLogs") {
      if (role !== "super") return json({ ok: false, error: "Khusus Super Admin." }, 403);
      if (stored) {
        stored.logs = [];
        await store.setJSON(STATE_KEY, stored);
      }
      return json({ ok: true, logs: [] });
    }

    if (action === "save") {
      if (!incoming || !incoming.sports || !incoming.events) {
        return json({ ok: false, error: "Format data tidak valid." }, 400);
      }

      // Server-side guard: Panitia biasa tidak boleh mengubah undian yang sudah dikunci di server
      if (role !== "super" && stored && stored.sports) {
        for (const id of Object.keys(stored.sports)) {
          const prevSport = stored.sports[id];
          const nextSport = incoming.sports[id];
          if (!nextSport) continue;
          if (prevSport.drawn) {
            if (!nextSport.drawn || JSON.stringify(prevSport.slots) !== JSON.stringify(nextSport.slots)) {
              return json({
                ok: false,
                conflict: true,
                error: "Undian cabang ini sudah dikunci oleh panitia lain. Memuat ulang data terbaru...",
                state: stripPrivate(stored)
              }, 409);
            }
          }
          if (prevSport.mode !== nextSport.mode) {
            return json({ ok: false, error: "Ubah jumlah tim hanya untuk Super Admin." }, 403);
          }
        }
      }

      const next = {
        ...incoming,
        pin: (stored && stored.pin) || DEFAULT_PIN,
        superPin: (stored && stored.superPin) || DEFAULT_SUPER_PIN,
        logs: appendLog(stored || incoming, logAction)
      };

      await store.setJSON(STATE_KEY, next);
      return json({
        ok: true,
        state: stripPrivate(next),
        logs: role === "super" ? next.logs : []
      });
    }

    return json({ ok: false, error: "Aksi tidak dikenal." }, 400);
  } catch (err) {
    return json({ ok: false, error: "Server error: " + (err && err.message ? err.message : String(err)) }, 500);
  }
};

export const config = {
  path: "/api/state"
};
