import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { createApi } from "../../platform/api.mjs";
import { validateConfig } from "../../platform/config.mjs";
import { authenticate } from "../../platform/accounts.mjs";
import { pgOptions } from "../../platform/store.mjs";
import { prepare } from "./seed.mjs";
import { registrar } from "./manifest.mjs";
import { revision } from "./check.mjs";
import { makeServer } from "../../server.js";
import { once } from "node:events";
const password = randomBytes(24).toString("hex"),
  secret = randomBytes(32).toString("hex");
const origin = "https://counter-piloto-71.onrender.com";
const env = {
  APP_URL: origin,
  NODE_ENV: "production",
  PG_LOCAL: "1",
  DATABASE_URL: process.env.CP_TEST_POSTGRES,
  OWNER_PLAN: "team",
  SETUP_CODE: secret,
  STRIPE_CHECKOUT_PAUSED: "1",
  OPEN_SIGNUP: "0",
};
assert.equal(new URL(env.DATABASE_URL).hostname, "127.0.0.1");
assert.equal(new URL(env.DATABASE_URL).pathname, "/counter_homologacao71_test");
assert.deepEqual(validateConfig(env), []);
const db = new Pool(pgOptions(env));
await db.query("CREATE EXTENSION IF NOT EXISTS vector");
const api = await createApi(env);
const server = makeServer({ api, revision }).listen(0, "127.0.0.1");
await once(server, "listening");
try {
  await prepare(api, env, secret, password);
  await prepare(api, env, secret, password);
  const count = async (kind) =>
    +(await db.query("SELECT COUNT(*) FROM cp_items WHERE kind=$1", [kind]))
      .rows[0].count;
  for (const [kind, n] of [
    ["project", 2],
    ["space", 2],
    ["run", 1],
    ["user", 2],
    ["session", 0],
  ])
    assert.equal(await count(kind), n, kind);
  const session = await authenticate(api.store, env, "login", {
    name: "observador71",
    password,
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const headers = {
    cookie: "__Host-counter=" + session.cookie,
    origin,
    "x-counter": "1",
    "content-type": "application/json",
  };
  const get = async (path) => (await fetch(base + path, { headers })).json();
  const state = await get("/api/state");
  assert.equal(state.projects.length, 1);
  assert.equal(state.projects[0].name, "Revisão 71");
  assert.equal(
    (await get("/api/state?p=" + state.projects[0].id)).runs.length,
    1,
  );
  assert.equal((await get("/healthz")).revision, revision);
  const signup = await fetch(base + "/api/signup", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "guest", password }),
  });
  assert.equal(signup.status, 403);
  const wizard = await registrar({
    db,
    origin,
    secret,
    activate: () => assert.fail(),
  });
  let status;
  const res = {
    setHeader() {},
    writeHead(n) {
      status = n;
    },
    end() {},
  };
  await wizard.handle({ method: "GET", url: "/homologacao/registrar" }, res);
  assert.equal(status, 200);
  await wizard.handle(
    { method: "GET", url: "/homologacao/retorno?code=fake", headers: {} },
    res,
  );
  assert.equal(status, 403);
  console.log(
    "Inicialização idempotente, isolamento, autenticação, importação, saúde, cadastro fechado e estado do manifesto OK.",
  );
} finally {
  server.close();
  await db.end();
  await api.close();
}
