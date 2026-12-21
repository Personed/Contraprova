import { randomBytes, createHash } from "node:crypto";
import { equal, encrypt, decrypt } from "../../platform/common.mjs";

const owner = 312632452;
const name = "Counter Piloto 71 Personed";
const appSlug = "counter-piloto-71-personed";
const permissions = {
  contents: "read",
  metadata: "read",
  pull_requests: "read",
  checks: "write",
};
const events = ["push", "pull_request"];
const reg = "/homologacao/registrar";
const cb = "/homologacao/retorno";
export const install =
  "https://github.com/apps/" + appSlug + "/installations/new";
const token = () => randomBytes(32).toString("hex");

export async function registrar({ db, origin, secret, activate }) {
  const key = createHash("sha256").update(secret).digest("hex");
  const aad = origin + "|app-71";
  await db.query(
    "CREATE TABLE IF NOT EXISTS pilot_installation (slot integer PRIMARY KEY CHECK(slot=1), vault text NOT NULL)",
  );
  const { rows } = await db.query(
    "SELECT vault FROM pilot_installation WHERE slot=1",
  );
  const read = (vault) => JSON.parse(decrypt(key, aad, vault));
  let stored = rows[0]?.vault;
  const requests = new Map();
  return {
    current: stored ? read(stored) : {},
    async handle(req, res) {
      const url = new URL(req.url, origin);
      const fail = (status = 403) => {
        res.writeHead(status);
        res.end("Não foi possível concluir o registro.");
      };
      res.setHeader("Cache-Control", "no-store");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; base-uri 'none'; form-action https://github.com; frame-ancestors 'none'",
      );
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      if (req.method !== "GET" || stored || url.origin !== origin)
        return fail(404);
      if (url.pathname === reg) {
        for (const [k, v] of requests)
          if (v.until < Date.now()) requests.delete(k);
        if (requests.size >= 80) return fail(429);
        const nonce = token(),
          state = token();
        requests.set(state, { nonce, until: Date.now() + 15 * 60000 });
        const data = {
          name,
          url: origin,
          redirect_url: origin + cb,
          hook_attributes: { url: origin + "/api/hooks/github", active: true },
          public: false,
          default_permissions: permissions,
          default_events: events,
          request_oauth_on_install: false,
        };
        const manifest = JSON.stringify(data)
          .replaceAll("&", "&amp;")
          .replaceAll('"', "&quot;")
          .replaceAll("<", "&lt;");
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "set-cookie":
            "__Host-registration=" +
            nonce +
            "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=900",
        });
        return res.end(`<!doctype html><html lang="pt-BR"><title>Counter · Homologação</title><h1>Homologação do Counter v1.1</h1>
          <p>Registro privado para Personed. Uso exclusivo no repositório sintético da issue 71.</p>
          <p>Leitura de conteúdo, metadados e PRs. Escrita de Checks. Eventos de push e pull request.</p>
          <form method="post" action="https://github.com/settings/apps/new?state=${state}">
          <input type="hidden" name="manifest" value="${manifest}"><button>Registrar App privado no GitHub</button></form></html>`);
      }
      if (url.pathname !== cb) return fail(404);
      const state = url.searchParams.get("state"),
        code = url.searchParams.get("code");
      const entry = requests.get(state);
      const nonce = req.headers.cookie?.match(
        /(?:^|; *)__Host-registration=([0-9a-f]{64})(?:;|$)/,
      )?.[1];
      if (
        !entry ||
        entry.until < Date.now() ||
        !equal(entry.nonce, nonce) ||
        !/^[a-zA-Z0-9_-]{16,256}$/.test(code || "")
      )
        return fail();
      requests.delete(state);
      const r = await fetch(
        "https://api.github.com/app-manifests/" + code + "/conversions",
        {
          redirect: "error",
          method: "POST",
          headers: {
            "User-Agent": "Counter-Piloto-71",
            Accept: "application/vnd.github+json",
          },
          signal: AbortSignal.timeout(15000),
        },
      );
      if (!r.ok) {
        console.warn("Conversão do manifesto", r.status);
        return fail(502);
      }
      const app = await r.json();
      // A conta do titular, escopos e URL são fixos. A chave privada nunca passa pelo cliente.
      if (
        app.owner?.id !== owner ||
        !Number.isSafeInteger(app.id) ||
        app.slug !== appSlug ||
        new URL(app.external_url).origin !== origin ||
        !app.pem ||
        !app.webhook_secret ||
        Object.keys(app.permissions || {}).some(
          (k) => permissions[k] !== app.permissions[k],
        ) ||
        Object.entries(permissions).some(
          ([k, v]) => k !== "metadata" && app.permissions?.[k] !== v,
        ) ||
        app.events?.length !== 2 ||
        !events.every((e) => app.events.includes(e))
      ) {
        console.warn("Cadastro fora do escopo da homologação");
        return fail();
      }
      const cfg = {
        GITHUB_APP_ID: String(app.id),
        GITHUB_APP_SLUG: app.slug,
        GITHUB_PRIVATE_KEY: app.pem,
        GITHUB_WEBHOOK_SECRET: app.webhook_secret,
      };
      const vault = encrypt(key, aad, JSON.stringify(cfg));
      const saved = await db.query(
        "INSERT INTO pilot_installation(slot,vault) VALUES (1,$1) ON CONFLICT DO NOTHING",
        [vault],
      );
      if (saved.rowCount !== 1) return fail(409);
      stored = vault;
      requests.clear();
      await activate(cfg);
      res.writeHead(303, {
        Location: install,
        "set-cookie":
          "__Host-registration=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax",
      });
      res.end();
    },
  };
}
