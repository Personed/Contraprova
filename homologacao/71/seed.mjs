import { createHmac } from "node:crypto";
import { authenticate } from "../../platform/accounts.mjs";
import { hash, context, charge } from "../../platform/common.mjs";
import { createProject, configure, record } from "../../platform/projects.mjs";
import samples from "../../web/demo.json" with { type: "json" };

const lab = "integracao71";
const repo = "personed/counter-piloto-71";
const account = (store, name) =>
  store.tx((db) => db.get("user", "", hash(name)));
const labPassword = (secret) =>
  createHmac("sha256", secret).update("integration-71").digest("hex");

export async function prepare(api, env, secret, password) {
  const { store } = api;
  for (const [name, space, title, pass] of [
    ["observador71", "Piloto de compreensão", "Revisão 71", password],
    [lab, "Integração isolada", "GitHub 71", labPassword(secret)],
  ]) {
    const user = await account(store, name);
    if (user && (await store.tx((db) => db.count("project", user.home))))
      continue;
    // Somente a segunda conta local precisa de cadastro interno. Nunca altere o ambiente HTTP.
    const session = await authenticate(
      store,
      name === lab ? { ...env, OPEN_SIGNUP: "1" } : env,
      user ? "login" : "signup",
      { name, space, password: pass, code: env.SETUP_CODE },
    );
    try {
      await store.tx(async (db) => {
        const ctx = await context(db, session.cookie, session.body.workspace);
        if (await db.count("project", ctx.ws.id)) return;
        const { id } = await createProject(db, ctx, { name: title });
        const p = await db.get("project", ctx.ws.id, id);
        if (name === lab)
          return configure(db, ctx, p, { requireRuns: false }, env);
        await charge(db, ctx.ws);
        await record(db, p, ctx.actor, { report: samples[2] });
      });
    } finally {
      await authenticate(store, env, "logout", {}, session.cookie);
    }
  }
}

export async function connectLab(api, env, secret) {
  const { store, github } = api;
  const { home } = await account(store, lab);
  const project = async () =>
    (await store.tx((db) => db.list("project", home, 1)))[0];
  let p = await project();
  if (!p.github) {
    const session = await authenticate(store, env, "login", {
      name: lab,
      password: labPassword(secret),
    });
    try {
      await github.connect(session.cookie, home, p.id, { repo });
    } finally {
      await authenticate(store, env, "logout", {}, session.cookie);
    }
    p = await project();
  }
  if (
    p.github.repo !== repo ||
    p.github.repoId !== 1505877345 ||
    p.base !== "main"
  )
    throw Error("Escopo inválido");
  const result = await github.diagnose(p);
  console.log(
    "GitHub App conferido. Repositório, permissões, eventos e referência",
    result.base,
    result.sha,
  );
}
