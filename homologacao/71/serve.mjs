import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { makeServer } from "../../server.js";
import { createApi } from "../../platform/api.mjs";
import { validateConfig } from "../../platform/config.mjs";
import { pgOptions } from "../../platform/store.mjs";
import { revision } from "./check.mjs";
import { prepare, connectLab } from "./seed.mjs";
import { registrar } from "./manifest.mjs";

const {
  RENDER_EXTERNAL_URL: origin,
  PILOT_SEAL: secret,
  PILOT_PASSWORD: password,
  PILOT_DB,
  PORT,
} = process.env;
const safe = (e) =>
  String(e?.code || "").match(/^[A-Z0-9_]{1,42}$/)?.[0] || e?.status || "falha";

async function start() {
  const url = new URL(PILOT_DB);
  if (
    !/^https:\/\/counter-piloto-71(?:-[a-z0-9-]+)?\.onrender\.com$/.test(
      origin,
    ) ||
    !/^dpg-[a-z0-9-]+(?:\.virginia-postgres\.render\.com)?$/.test(
      url.hostname,
    ) ||
    !/^\/counter_piloto_71(?:_[a-z0-9]+)?$/.test(url.pathname) ||
    !Number(PORT) ||
    !(secret?.length >= 32) ||
    !(password?.length >= 24)
  )
    throw Error("Ambiente inválido");
  // O nome externo tem certificado TLS válido para o cliente PostgreSQL do candidato.
  if (!url.hostname.includes("."))
    url.hostname += ".virginia-postgres.render.com";
  const env = {
    NODE_ENV: "production",
    APP_URL: origin,
    PORT,
    DATABASE_URL: url.href,
    SETUP_CODE: randomBytes(32).toString("hex"),
    OWNER_PLAN: "team",
    OPEN_SIGNUP: "0",
    STRIPE_CHECKOUT_PAUSED: "1",
  };
  const db = new Pool({ ...pgOptions(env), max: 2 });
  db.on("error", (e) => console.warn("PostgreSQL", safe(e)));
  await db.query("CREATE EXTENSION IF NOT EXISTS vector");
  let active, handler, retry;
  async function activate(config) {
    const settings = { ...env, ...config };
    if (validateConfig(settings).length) throw Error("Configuração inválida");
    const api = await createApi(settings);
    await prepare(api, settings, secret, password);
    const previous = active;
    active = api;
    handler = makeServer({ api, revision, token: "", origin: "" });
    await previous?.close();
    if (config.GITHUB_APP_ID) {
      let left = 80;
      const bind = async () => {
        try {
          await connectLab(api, settings, secret);
        } catch (e) {
          if (left % 8 === 0)
            console.log(
              "Aguardando instalação e prova",
              safe(e),
              e.message?.match(/^GitHub respondeu (\d+)/)?.[1] || "",
            );
          if (--left > 0) retry = setTimeout(bind, 20000);
        }
      };
      retry = setTimeout(bind, 10000);
    }
  }
  const wizard = await registrar({ db, origin, secret, activate });
  await activate(wizard.current);
  const server = createServer(
    { requestTimeout: 15000, headersTimeout: 10000 },
    async (req, res) => {
      if (!req.url.startsWith("/homologacao/"))
        return handler.emit("request", req, res);
      try {
        await wizard.handle(req, res);
      } catch (e) {
        console.warn("Registro não concluído", safe(e));
        res.writeHead(503);
        res.end();
      }
    },
  );
  server.listen(+PORT, "0.0.0.0", () =>
    console.log("Homologação 71 pronta. Convites ativos, cobrança desligada."),
  );
  process.once("SIGTERM", () => {
    clearTimeout(retry);
    server.close(async () => {
      await active.close();
      await db.end();
    });
  });
}
start().catch((e) => {
  console.error(
    "Homologação 71 indisponível",
    safe(e),
    e.stack
      ?.split("\n")
      .find((s) => /^\s+at .*\.m?js:\d+:\d+/.test(s))
      ?.trim()
      .slice(-90),
  );
  process.exit(1);
});
