// E2E mock Supabase (GoTrue + PostgREST subset) for the "configured-mock"
// Playwright project. This is an explicitly mocked local test environment:
// it is NOT a live Supabase project and it proves nothing about production
// RLS, migrations, or realtime. It only lets the built app run its live-mode
// code paths end to end against deterministic fixtures.
import http from "node:http";

const PORT = Number(process.env.MOCK_SUPABASE_PORT || 54321);
const HOST = "127.0.0.1";
const USER_ID = "11111111-1111-1111-1111-111111111111";
const ACCESS_TOKEN = "e2e-access-token";
const USER = {
  id: USER_ID,
  aud: "authenticated",
  role: "authenticated",
  email: "e2e@example.com",
  email_confirmed_at: "2026-12-01T00:00:00Z",
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: { full_name: "E2E Tester" },
  created_at: "2026-12-01T00:00:00Z",
};
const SESSION = {
  access_token: ACCESS_TOKEN,
  token_type: "bearer",
  expires_in: 3600 * 24 * 30,
  expires_at: Math.floor(Date.now() / 1000) + 3600 * 24 * 30,
  refresh_token: "e2e-refresh-token",
  user: USER,
};

// Events: the "Rooftop Mixer" is deliberately inconsistent on purpose: the
// row says 2 of 3, but three membership rows exist, so the client-side
// capacity guard passes and the guarded join_event RPC must refuse it. That
// exercises the EVENT_FULL mapping end to end.
const events = [
  {
    id: "e2e-event-open",
    title: "Board Games Night",
    description: "Mocked fixture event",
    event_type: "meetup",
    location: "Game Cafe",
    event_date: "2026-12-20T18:00:00Z",
    max_participants: 10,
    current_participants: 1,
    interest_tags: ["games"],
    created_by: USER_ID,
  },
  {
    id: "e2e-event-full",
    title: "Rooftop Mixer",
    description: "Mocked fixture event (full server-side)",
    event_type: "meetup",
    location: "Rooftop",
    event_date: "2026-12-21T19:00:00Z",
    max_participants: 3,
    current_participants: 2,
    interest_tags: ["music"],
    created_by: USER_ID,
  },
  {
    id: "e2e-event-online",
    title: "Sunset Online Social",
    description: "Mocked fixture event (schema-documented online type)",
    event_type: "online",
    location: "Online",
    event_date: "2026-12-22T18:00:00Z",
    max_participants: 10,
    current_participants: 0,
    interest_tags: ["online"],
    created_by: USER_ID,
  },
  {
    id: "e2e-event-unknown-type",
    title: "Resume Workshop",
    description: "Mocked fixture event (unknown type stays visible)",
    event_type: "workshop",
    location: "Library",
    event_date: "2026-12-23T18:00:00Z",
    max_participants: 10,
    current_participants: 0,
    interest_tags: ["career"],
    created_by: USER_ID,
  },
];
const initialParticipants = [
  { event_id: "e2e-event-open", user_id: "aaaa0000-0000-0000-0000-00000000000a" },
  { event_id: "e2e-event-full", user_id: "bbbb0000-0000-0000-0000-00000000000b" },
  { event_id: "e2e-event-full", user_id: "cccc0000-0000-0000-0000-00000000000c" },
];
// Each fresh password sign-in (one per test) resets join state, so tests are
// order-independent and CI retries stay deterministic.
let participants = JSON.parse(JSON.stringify(initialParticipants));

const json = (res, code, body, extra = {}) => {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  res.writeHead(code, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "*",
    ...(payload ? { "content-length": Buffer.byteLength(payload) } : {}),
    ...extra,
  });
  res.end(payload);
};

const parseFilters = (url) => {
  const filters = [];
  for (const [key, value] of url.searchParams) {
    if (["select", "order", "limit", "offset", "apikey", "apikey_header"].includes(key)) continue;
    if (value.startsWith("eq.")) filters.push({ key, op: "eq", value: value.slice(3) });
    else if (value.startsWith("in.")) {
      const list = value.slice(3).replace(/[()"]/g, "").split(",").filter(Boolean);
      filters.push({ key, op: "in", value: list });
    }
  }
  return filters;
};

const matches = (row, filters) =>
  filters.every((f) =>
    f.op === "eq" ? String(row[f.key]) === f.value : f.op === "in" ? f.value.includes(String(row[f.key])) : true
  );

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const path = url.pathname;
  const auth = req.headers.authorization || "";

  if (req.method === "OPTIONS") return json(res, 204);

  // GoTrue
  if (path === "/auth/v1/token") {
    const grant = url.searchParams.get("grant_type");
    if (grant === "password") {
      let body = "";
      for await (const chunk of req) body += chunk;
      try {
        const { email, password } = JSON.parse(body || "{}");
        if (email === "e2e@example.com" && password === "e2e-password") {
          participants = JSON.parse(JSON.stringify(initialParticipants));
          return json(res, 200, SESSION);
        }
        return json(res, 400, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" });
      } catch {
        return json(res, 400, { code: 400, msg: "bad json" });
      }
    }
    if (grant === "refresh_token") return json(res, 200, SESSION);
    return json(res, 400, { code: 400, msg: "unsupported grant" });
  }
  if (path === "/auth/v1/user") {
    if (auth === `Bearer ${ACCESS_TOKEN}`) return json(res, 200, USER);
    return json(res, 401, { code: 401, msg: "Invalid token" });
  }
  if (path === "/auth/v1/logout" && req.method === "POST") return json(res, 204);

  // PostgREST RPCs
  if (path === "/rest/v1/rpc/join_event" && req.method === "POST") {
    if (auth !== `Bearer ${ACCESS_TOKEN}`) {
      return json(res, 401, { code: "P0001", message: "permission denied" });
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const { p_event_id: eventId } = JSON.parse(body || "{}");
    const event = events.find((e) => e.id === eventId);
    if (!event) return json(res, 404, { code: "P0001", message: "EVENT_NOT_FOUND" });
    const already = participants.some((p) => p.event_id === eventId && p.user_id === USER_ID);
    if (already) return json(res, 204);
    // Race simulation: the client guard read 2 of 3, but by the time the join
    // lands the guarded RPC sees the event full and refuses with EVENT_FULL.
    if (eventId === "e2e-event-full") {
      return json(res, 400, { code: "P0001", message: "EVENT_FULL: join_event refused an overbooked join", hint: null, details: null });
    }
    if (event.max_participants != null && participants.filter((p) => p.event_id === eventId).length >= event.max_participants) {
      return json(res, 400, { code: "P0001", message: "EVENT_FULL: join_event refused an overbooked join", hint: null, details: null });
    }
    participants.push({ event_id: eventId, user_id: USER_ID });
    return json(res, 204);
  }

  // PostgREST tables
  const tableMatch = path.match(/^\/rest\/v1\/([a-z_]+)$/);
  if (tableMatch) {
    const table = tableMatch[1];
    const wantsObject = (req.headers.accept || "").includes("vnd.pgrst.object");
    const filters = parseFilters(url);

    if (req.method === "GET") {
      let rows;
      if (table === "events") {
        rows = events.map((e) => {
          const select = url.searchParams.get("select") || "";
          if (select.includes("host:profiles")) {
            return { ...e, host: { full_name: "Host Name", avatar_url: null } };
          }
          return { ...e };
        });
      } else if (table === "event_participants") {
        rows = participants.map((p) => ({ ...p }));
      } else if (table === "profiles") {
        rows = [{ id: USER_ID, username: "e2e_tester", full_name: "E2E Tester", avatar_url: null }];
      } else {
        rows = [];
      }
      rows = rows.filter((row) => matches(row, filters));
      if (wantsObject) {
        if (rows.length === 1) return json(res, 200, rows[0]);
        return json(res, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: null, hint: null });
      }
      return json(res, 200, rows);
    }

    if (req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      let row;
      try {
        row = JSON.parse(body || "{}");
      } catch {
        return json(res, 400, { code: "PGRST102", message: "bad json" });
      }
      if (table === "event_participants") {
        if (participants.some((p) => p.event_id === row.event_id && p.user_id === row.user_id)) {
          return json(res, 409, { code: "23505", message: "duplicate key value violates unique constraint", details: null, hint: null });
        }
        participants.push(row);
      }
      return json(res, 201, [row]);
    }

    if (req.method === "PATCH") return json(res, 204);
    if (req.method === "DELETE") return json(res, 204);
    return json(res, 405, { code: "405", message: "method not allowed" });
  }

  return json(res, 200, []);
});

server.listen(PORT, HOST, () => {
  console.log(`mock supabase listening on http://${HOST}:${PORT}`);
});
