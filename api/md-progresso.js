const { query } = require("./_lib/db");
const { verifyToken, cors } = require("./_lib/auth");

const STALE_MS = 3 * 60 * 1000;

function iso(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

module.exports = async function handler(req, res) {
  cors(res);

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  try {
    await verifyToken(req);
  } catch (authErr) {
    res.status(authErr.statusCode || 401).json({ error: authErr.message });
    return;
  }

  if (req.method !== "GET") {
    res.status(405).json({ error: "Metodo nao permitido." });
    return;
  }

  let row = null;
  try {
    const result = await query(
      `SELECT run_id, execucao_id, etapa, pagina, paginas_total,
              clientes_feitos, clientes_total, clientes_pulados, erros,
              playlists_ok, playlists_falhas,
              iniciado_em, atualizado_em, finalizado_em
         FROM md_progresso
        WHERE id = 1`
    );
    row = result.rows[0] || null;
  } catch (err) {
    // Tabela ainda não existe (primeira execução após o deploy).
    if (err.code !== "42P01") throw err;
  }

  if (!row) {
    res.status(200).json({ ativo: false });
    return;
  }

  const iniciado = iso(row.iniciado_em);
  const atualizado = iso(row.atualizado_em);
  const finalizado = iso(row.finalizado_em);
  const agora = Date.now();
  const decorrido = iniciado ? Math.max(0, Math.floor((agora - Date.parse(iniciado)) / 1000)) : null;
  const ativo = !finalizado && atualizado ? agora - Date.parse(atualizado) < STALE_MS : false;

  const feitos = Number(row.clientes_feitos) || 0;
  const totalClientes = Number(row.clientes_total) || 0;
  const pagina = Number(row.pagina) || 0;
  const paginasTotal = Number(row.paginas_total) || 0;

  let percentual = null;
  if (totalClientes > 0) percentual = Math.min(100, (feitos / totalClientes) * 100);
  else if (paginasTotal > 0) percentual = Math.min(100, (pagina / paginasTotal) * 100);

  let eta = null;
  if (ativo && decorrido !== null) {
    if (totalClientes > 0 && feitos > 0 && feitos < totalClientes) {
      eta = Math.round((decorrido / feitos) * (totalClientes - feitos));
    } else if (paginasTotal > 0 && pagina > 0 && pagina < paginasTotal) {
      eta = Math.round((decorrido / pagina) * (paginasTotal - pagina));
    }
  }

  res.status(200).json({
    ativo,
    run_id: row.run_id || null,
    execucao_id: row.execucao_id ?? null,
    etapa: row.etapa || null,
    pagina,
    paginas_total: paginasTotal || null,
    clientes_feitos: feitos,
    clientes_total: totalClientes || null,
    clientes_pulados: Number(row.clientes_pulados) || 0,
    erros: Number(row.erros) || 0,
    playlists_ok: Number(row.playlists_ok) || 0,
    playlists_falhas: Number(row.playlists_falhas) || 0,
    percentual: percentual === null ? null : Number(percentual.toFixed(1)),
    decorrido_segundos: decorrido,
    eta_segundos: eta,
    iniciado_em: iniciado,
    atualizado_em: atualizado,
    finalizado_em: finalizado,
  });
};
