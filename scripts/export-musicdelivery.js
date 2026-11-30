#!/usr/bin/env node
/**
 * Exporta o estado atual do Neon (PostgreSQL) para um SQLite no formato do
 * extrator, para servir de base ao modo incremental.
 *
 * Uso: node scripts/export-musicdelivery.js [caminho/para/musicdelivery.db]
 * Lê DATABASE_URL de process.env ou do .env na raiz do projeto.
 *
 * O schema do SQLite é criado pelo próprio extrator (`--init-db`), então não
 * há DDL duplicada aqui. Se o Neon ainda não tiver as tabelas (primeira
 * execução), o banco sai vazio e a extração completa roda normalmente.
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { DatabaseSync } = require("node:sqlite");
const { Pool } = require("pg");

const ROOT = path.join(__dirname, "..");
const EXTRACTOR = path.join(ROOT, "python_musicdelivery", "musicdelivery_extract.py");
const PYTHON = process.env.PYTHON || "python3";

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

// JSONB chega como objeto/array do driver pg; o SQLite guarda texto JSON.
function jsonb(v) {
  if (v === null || v === undefined) return null;
  return typeof v === "string" ? v : JSON.stringify(v);
}

// DATE do pg vira Date à meia-noite local. Usar os componentes locais evita
// o deslocamento de um dia que toISOString() provoca em fuso negativo.
function dateOnly(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, "0");
    const d = String(v.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  const s = String(v).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function ts(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  return String(v).trim() || null;
}

function nn(v) {
  return v === "" || v === undefined ? null : v;
}

// Tabela que ainda não existe no Neon (primeira execução) não é erro.
async function querySafe(pool, sql) {
  try {
    return (await pool.query(sql)).rows;
  } catch (e) {
    if (e.code === "42P01") return [];
    throw e;
  }
}

function insertRows(db, table, cols, rows) {
  if (!rows.length) return 0;
  const placeholders = cols.map(() => "?").join(",");
  const stmt = db.prepare(
    `INSERT INTO ${table} (${cols.join(",")}) VALUES (${placeholders})`
  );
  for (const row of rows) stmt.run(...row);
  return rows.length;
}

async function main() {
  loadEnv();
  const dbPath = process.argv[2] || "/tmp/musicdelivery.db";
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL não definida.");

  // Recria o SQLite do zero para não herdar estado de uma execução anterior.
  for (const suffix of ["", "-wal", "-shm"]) {
    fs.rmSync(dbPath + suffix, { force: true });
  }
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  console.log(`Criando schema do SQLite em ${dbPath}...`);
  execFileSync(PYTHON, [EXTRACTOR, "--init-db", "--db", dbPath], { stdio: "inherit" });

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });

  try {
    const clientes = await querySafe(pool, "SELECT * FROM md_clientes");
    const contatos = await querySafe(pool, "SELECT * FROM md_contatos");
    const playlists = await querySafe(pool, "SELECT * FROM md_playlists");
    const detalhes = await querySafe(pool, "SELECT * FROM md_playlist_detalhes");
    const vinculos = await querySafe(pool, "SELECT * FROM md_playlist_clientes");
    const execucoes = await querySafe(pool, "SELECT * FROM md_execucoes");
    const metas = await querySafe(pool, "SELECT * FROM md_meta");

    console.log(
      `Lidos do Neon: ${clientes.length} clientes, ${playlists.length} playlists, ` +
      `${detalhes.length} detalhes, ${vinculos.length} vínculos, ${contatos.length} contatos, ` +
      `${execucoes.length} execuções, ${metas.length} meta.`
    );

    const db = new DatabaseSync(dbPath);
    try {
      db.exec("BEGIN");

      insertRows(db, "clientes", [
        "id","nome_listagem","nome_razaosocial","nome_fantasia","cnpj","telefone","celular","email","status",
        "contrato_vinculado","data_inicio","data_fim","data_inicio_iso","data_fim_iso","tipo","filiais_vinculadas",
        "endereco","cidade","estado","pais","cep","nome_responsavel","rgcpf_responsavel","email_responsavel",
        "telefone_responsavel","celular_responsavel","banco","agencia","conta","titular","forma_envio","observacoes",
        "feedback","checklist_json","responsavel_listagem","playlists_listagem","playlists_listagem_json",
        "forma_envio_listagem","observacoes_listagem","status_listagem","url","dados_json","coleta_avisos",
        "coleta_completa","coletado_em","atualizado_em",
      ], clientes.map((r) => [
        r.id, nn(r.nome_listagem), nn(r.nome_razaosocial), nn(r.nome_fantasia), nn(r.cnpj), nn(r.telefone),
        nn(r.celular), nn(r.email), r.status, nn(r.contrato_vinculado), nn(r.data_inicio), nn(r.data_fim),
        dateOnly(r.data_inicio_iso), dateOnly(r.data_fim_iso), nn(r.tipo), jsonb(r.filiais_vinculadas),
        nn(r.endereco), nn(r.cidade), nn(r.estado), nn(r.pais), nn(r.cep), nn(r.nome_responsavel),
        nn(r.rgcpf_responsavel), nn(r.email_responsavel), nn(r.telefone_responsavel), nn(r.celular_responsavel),
        nn(r.banco), nn(r.agencia), nn(r.conta), nn(r.titular), nn(r.forma_envio), nn(r.observacoes),
        nn(r.feedback), jsonb(r.checklist_json), nn(r.responsavel_listagem), nn(r.playlists_listagem),
        jsonb(r.playlists_listagem_json), nn(r.forma_envio_listagem), nn(r.observacoes_listagem),
        nn(r.status_listagem), nn(r.url), jsonb(r.dados_json), nn(r.coleta_avisos),
        r.coleta_completa ?? 0, ts(r.coletado_em), ts(r.atualizado_em),
      ]));

      insertRows(db, "contatos_cliente",
        ["cliente_id","ordem","cargo_area","nome","email","telefone_celular"],
        contatos.map((r) => [
          r.cliente_id, r.ordem ?? 0, nn(r.cargo_area), nn(r.nome), nn(r.email), nn(r.telefone_celular),
        ]));

      insertRows(db, "playlists_cliente",
        ["cliente_id","ordem","playlist_id","nome","codigo","nao_mesclar","data_vinculacao","url"],
        playlists.map((r) => [
          r.cliente_id, r.ordem ?? 0, r.playlist_id, nn(r.nome), nn(r.codigo),
          r.nao_mesclar, nn(r.data_vinculacao), nn(r.url),
        ]));

      insertRows(db, "playlists_detalhes", [
        "playlist_id","titulo","tipo_playlist","genero","idades","classes_sociais",
        "hour_start","hour_end","observacoes","status_playlist","musicas_count",
        "musicas_json","data_criacao","coletado_em",
      ], detalhes.map((r) => [
        r.playlist_id, nn(r.titulo), nn(r.tipo_playlist), nn(r.genero),
        jsonb(r.idades), jsonb(r.classes_sociais), nn(r.hour_start), nn(r.hour_end),
        nn(r.observacoes), r.status_playlist, r.musicas_count ?? 0,
        jsonb(r.musicas), nn(r.data_criacao), ts(r.coletado_em),
      ]));

      insertRows(db, "playlist_clientes",
        ["playlist_id","cliente_id","nome_cliente","codigo_contrato","tocar_sazonal","data_inicial","data_final"],
        vinculos.map((r) => [
          r.playlist_id, r.cliente_id, nn(r.nome_cliente), nn(r.codigo_contrato),
          r.tocar_sazonal, nn(r.data_inicial), nn(r.data_final),
        ]));

      const execCols = ["id","iniciado_em","finalizado_em","paginas","clientes_novos",
        "clientes_pulados","erros","status","mensagem"];
      if (execucoes.length && "clientes_atualizados" in execucoes[0]) {
        execCols.splice(5, 0, "clientes_atualizados");
      }
      insertRows(db, "execucoes", execCols, execucoes.map((r) => {
        const row = [
          r.id, ts(r.iniciado_em), ts(r.finalizado_em), r.paginas ?? 0,
          r.clientes_novos ?? 0, r.clientes_pulados ?? 0, r.erros ?? 0,
          nn(r.status), nn(r.mensagem),
        ];
        if (execCols.includes("clientes_atualizados")) row.splice(5, 0, r.clientes_atualizados ?? 0);
        return row;
      }));

      insertRows(db, "meta", ["chave","valor"], metas.map((r) => [r.chave, nn(r.valor)]));

      db.exec("COMMIT");
      console.log("Exportação concluída com sucesso.");
    } catch (e) {
      try { db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw e;
    } finally {
      db.close();
    }
  } finally {
    await pool.end();
  }
}

main().catch((e) => { console.error("ERRO:", e.message); console.error(e.stack); process.exit(1); });
