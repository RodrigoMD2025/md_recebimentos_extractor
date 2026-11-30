#!/usr/bin/env node
/**
 * Publica no Neon o andamento da extração de Clientes MD.
 *
 * O extrator Python grava um JSON (--progress-file) a cada etapa; este
 * processo lê o arquivo e faz upsert na tabela md_progresso. Assim o painel
 * consegue mostrar barra, ETA e cronômetro mesmo com o job rodando no GitHub,
 * que só expõe em qual step a execução está.
 *
 * Uso: node scripts/publish-musicdelivery-progress.js \
 *        --file /tmp/md-progress.json --run-id "$GITHUB_RUN_ID"
 */
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

const ROOT = path.join(__dirname, "..");
const DDL = `
CREATE TABLE IF NOT EXISTS md_progresso (
    id               INTEGER PRIMARY KEY,
    run_id           TEXT,
    execucao_id      INTEGER,
    etapa            TEXT,
    pagina           INTEGER DEFAULT 0,
    paginas_total    INTEGER,
    clientes_feitos  INTEGER DEFAULT 0,
    clientes_total   INTEGER,
    clientes_pulados INTEGER DEFAULT 0,
    erros            INTEGER DEFAULT 0,
    playlists_ok     INTEGER DEFAULT 0,
    playlists_falhas INTEGER DEFAULT 0,
    iniciado_em      TIMESTAMPTZ,
    atualizado_em    TIMESTAMPTZ DEFAULT NOW(),
    finalizado_em    TIMESTAMPTZ
)`;

const UPSERT = `
INSERT INTO md_progresso
    (id, run_id, execucao_id, etapa, pagina, paginas_total, clientes_feitos,
     clientes_total, clientes_pulados, erros, playlists_ok, playlists_falhas,
     iniciado_em, atualizado_em, finalizado_em)
VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), $13)
ON CONFLICT (id) DO UPDATE SET
    run_id           = EXCLUDED.run_id,
    execucao_id      = EXCLUDED.execucao_id,
    etapa            = EXCLUDED.etapa,
    pagina           = EXCLUDED.pagina,
    paginas_total    = EXCLUDED.paginas_total,
    clientes_feitos  = EXCLUDED.clientes_feitos,
    clientes_total   = EXCLUDED.clientes_total,
    clientes_pulados = EXCLUDED.clientes_pulados,
    erros            = EXCLUDED.erros,
    playlists_ok     = EXCLUDED.playlists_ok,
    playlists_falhas = EXCLUDED.playlists_falhas,
    iniciado_em      = EXCLUDED.iniciado_em,
    atualizado_em    = NOW(),
    finalizado_em    = EXCLUDED.finalizado_em`;

function loadEnv() {
  if (process.env.DATABASE_URL) return;
  const envPath = path.join(ROOT, ".env");
  if (!fs.existsSync(envPath)) return;
  const text = fs.readFileSync(envPath, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] == null) process.env[m[1]] = v;
  }
}

function parseArgs(argv) {
  const args = { file: "/tmp/md-progress.json", runId: process.env.GITHUB_RUN_ID || null, interval: 3000 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--file") args.file = argv[++i];
    else if (a === "--run-id") args.runId = argv[++i];
    else if (a === "--interval") args.interval = Number(argv[++i]) || 3000;
  }
  return args;
}

const log = (msg) => console.log(`${new Date().toISOString()} [progresso] ${msg}`);

function readSnapshot(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

async function main() {
  loadEnv();
  const args = parseArgs(process.argv.slice(2));
  if (!process.env.DATABASE_URL) {
    log("DATABASE_URL ausente; publisher desligado.");
    return;
  }

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
    max: 2,
    idleTimeoutMillis: 30000,
  });
  await pool.query(DDL);

  let lastSerialized = null;
  let lastWriteAt = 0;
  let finishing = false;
  let finished = false;

  async function publish(snapshot, final, force = false) {
    if (!snapshot) return;
    const serialized = JSON.stringify(snapshot) + (final ? "!final" : "");
    // Mesmo sem mudança, reescreve a cada 60s: o painel considera o progresso
    // inativo depois de 3 min, e uma etapa longa (retry de playlists) não muda
    // os contadores.
    if (serialized === lastSerialized && !force && Date.now() - lastWriteAt < 60000) return;
    lastSerialized = serialized;
    lastWriteAt = Date.now();
    const n = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
    await pool.query(UPSERT, [
      args.runId,
      n(snapshot.execucao_id),
      snapshot.etapa || null,
      n(snapshot.pagina) || 0,
      n(snapshot.paginas_total),
      n(snapshot.clientes_feitos) || 0,
      n(snapshot.clientes_total),
      n(snapshot.clientes_pulados) || 0,
      n(snapshot.erros) || 0,
      n(snapshot.playlists_ok) || 0,
      n(snapshot.playlists_falhas) || 0,
      snapshot.iniciado_em || null,
      final ? new Date() : null,
    ]);
  }

  async function shutdown() {
    if (finishing || finished) return;
    finishing = true;
    try {
      await publish(readSnapshot(args.file), true, true);
    } catch (e) {
      log(`falha no upsert final: ${e.message}`);
    }
    finished = true;
  }

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  while (!finished) {
    const snapshot = readSnapshot(args.file);
    if (snapshot) {
      try {
        await publish(snapshot, snapshot.etapa === "concluido");
      } catch (e) {
        log(`falha no upsert: ${e.message}`);
      }
      if (snapshot.etapa === "concluido") {
        finished = true;
        break;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, args.interval));
  }

  await pool.end();
  log("encerrado.");
}

main().catch((e) => {
  console.error("ERRO no publisher de progresso:", e.message);
  process.exit(1);
});
