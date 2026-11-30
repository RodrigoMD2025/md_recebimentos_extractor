# AGENTS.md — Session Summary

## Goal
Fix production app (Recebimentos/Contratos sections), align local server with production API format, add weekly contracts card + bar chart click filter, and deliver the "Sem Atualização" menu — a per-cycle list of clients that require action.

## Constraints & Preferences
- All API endpoints must return valid JSON, not HTML.
- Local test server (`server_local.js`) must mirror production API response shapes.
- Changes tested locally on `http://localhost:3456`, then pushed to GitHub for Vercel auto-deploy.

## Progress
### Done
- **"Sem Atualização" reescrito sobre o ciclo real (anual).** Medir "meses sem pagamento" estava errado: com contratos de 0–11 meses e intervalo mediano de 366 dias entre contratos do mesmo cliente, 6 meses sem pagamento é o fim normal de um ciclo. A lista agora tem 4 segmentos:
  - `atraso` (prio 1, cobrança): parcela com vencimento JÁ PASSADO e não paga
  - `ciclo_encerrado` (prio 2, renegociação): ciclo terminou e o cliente não assinou outro
  - `nunca_pagou` (prio 3): parcelas emitidas, nenhuma paga
  - `sem_faturamento` (prio 4): contrato Ativo que nunca emitiu parcela
  - Cliente com `reassinou_depois` sai da lista (é lead, não caso perdido). Toggle "incluir reativados" para auditoria.
- View `v_sem_atualizacao` reescrita: colunas `situacao`, `prioridade`, `ciclo_fechado`, `reassinou_depois`, `inicio_novo_contrato`, `fim_contrato`, `dias_sem_contrato`, `dias_atraso`, `parcelas_vencidas`, `valor_vencido`, `valor_referencia`.
- **`nao_ativo` x `corte_antecipado`: o aviso de 30 dias.** O cliente cumpre 30 dias de aviso ao encerrar, e é nesse intervalo que vence a última parcela. Ela não é inadimplência — é a prova de que o ciclo fechou com o pagamento em dia. O `MD2339` (Condomínio Shopping Center Cerrado) aparecia como "vencido" por R$ 454,76 sem nunca ter deixado de pagar nada.
  - `nao_ativo` (prio 1): sem contrato em vigor (`sem_contrato_vigente`), pagou conosco (`ja_pagou`), dentro da carência de 180 dias e com **no máximo 1 parcela em aberto**.
  - `corte_antecipado` (prio 3): saiu no meio do ciclo, `duracao_dias < 330`.
  - O teto de 1 parcela é o que segura a regra. Sem ele, `nao_ativo` engolia 36 clientes com 2 a 4 parcelas em aberto — incluindo R$ 18.372,28 com 87 dias de atraso — e a cobrança sumia da lista. `atraso` é inadimplência real: 48 clientes, 44 deles com mais de uma parcela vencida.
  - `situacao` e `prioridade` usam o MESMO `CASE`, na mesma ordem, com um número por segmento. As duas colunas já divergiram uma vez por duplicar a regra; o `CASE` de prioridade está logo abaixo do de `situacao` e precisa ser editado em conjunto.
- 8 segmentos finais: `cliente_ativo` (0) · `atraso` (1) · `nao_ativo` (2) · `corte_antecipado` (3) · `ciclo_encerrado` (4) · `nunca_pagou` (5) · `sem_faturamento` (6) · `sem_acao` (9).
- **CHURN É TEMPO, COBRANÇA É DINHEIRO. São ortogonais e não devem ser misturados.** A lista de 94 cancelamentos confirmados pela gestão (`_stg_cancel`) refutou a hipótese de que dado financeiro detecte churn: dos 77 que casam com a base, **91% pagaram tudo em dia e não deixaram saldo nenhum** — só 9% têm dívida. Já o relógio de 180 dias (`ciclo_fechado`) acerta **99%**. Consequência: `nao_ativo` foi rebaixado de "perda" para **"renovação pendente"** (papelada, o cliente está operando). Quem encerra de fato é o `ciclo_encerrado`, quando os 180 dias passam — não o extrato.
  - `situacao` e `prioridade` divergem **de propósito** agora, e é a única divergência permitida: `situacao` decide qual balde o cliente cai (regra de cobrança — a parcela final do aviso de 30 dias não é inadimplência, por isso `nao_ativo` vem antes de `atraso` no `CASE`); `prioridade` só ordena a fila de trabalho (dinheiro antes de papelada). Os dois `CASE` precisam cobrir exatamente os mesmos 8 segmentos, e o teste de `nao_ativo` vem antes do de `atraso` na prioridade porque eles se sobrepõem no teste de dinheiro.
  - **Não tentar de novo inferir churn pelo financeiro.** A tese de "parcela vencida há > 90 dias = encerrado" parecia funcionar no grupo do MD2339 e era verdade para n=1, mas erra em 91% dos casos reais.
- Tabela `clientes_cancelados` (39 inserts literais + 8 resolvidos): cliente canônico confirmado como cancelado, **join por igualdade exata**. A suppressão entra uma única vez no topo do `WHERE` da API, fora de todos os filtros — injetar a condição dentro deles já vazou uma vez num `OR` (`AND` liga antes que `OR`) e cancelados com `dias_sem_contrato >= N` passariam.
  - Resolver nome informal da `_stg_cancel` para o `cliente` canônico **não é seguro em SQL**: `LIKE` com substring casa 94/94 mas com falsos positivos, e word-boundary só resolve 35. O pior caso é "Cerrado Shopping", que por trigram iria para o MD778 em vez do MD2339. Falso positivo esconde cliente vivo da lista — o pior erro possível aqui. Os 47 restantes precisam de resolução manual; a ausência é o default seguro.
  - A lista do usuário tem nomes informais duplicados no banco ("Shopping Independência" vs "ASSOCIAÇÃO DOS LOJISTAS DO INDEPENDENCIA SHOPPING"), então a correspondência é por marca comercial, não por razão social.
- `api/sem-atualizacao.js`: filtro `?dias=` (90/180/365/730) substitui `?meses=`; cards contam sempre os 4 segmentos (navegação) via segunda query; `NULLS LAST` explícito.
- Removed 6 stray closing braces in `public/js/app.js` that caused SyntaxError (commit `9313651`, deployed).
- Reverted `DEFAULT_REPO` from `md_extractor` to `md_recebimentos_extractor` in `api/_lib/github.js` (commit `8a17fb0`, deployed).
- Updated `server_local.js` `/api/stats` and `/api/recebimentos` to match production response format (views `v_stats_por_ano`, `v_status_distribuicao`, pagination, filters, summary).
- Added `signOut` and `toggleYearTag()` to mock auth and frontend.
- Replaced "Vencidos" card with "Esta Semana (dom–sáb)" card in Contracts section.
- Added `?semana=1` handler to both `api/contratos.js` and `server_local.js`.
- Production app now working: all sections show live data after login.
- Added `?mes=MM/YYYY` filter to contratos API for bar chart click filtering.
- Added `onClick` handler to Chart.js bar chart to filter contracts table by month.
- Added `ct-filtro-mes-label` span to show active month filter in UI.
- Updated `limparFiltrosContratos()` to also clear the mes filter.

### In Progress
- Testing locally before committing.

### Blocked
- (none)

## Key Decisions
- Removed "Vencidos" card because overdue contracts are less actionable than current-week expirations.
- `server_local.js` kept in `.gitignore` (local dev tool only); produção API files (`api/`) committed normally.

## Next Steps
- Validar o menu reescrito no navegador em producao.
- Investigar a extracao: 214 Inativos com `data_termino = 'Não definido'`, 44 contratantes vazios, 2 registros orfaos de R$ 330k.
- A primeira execucao incremental real ja rodou (30/11, run 125733050509); o `playlist_falhas` esta no Neon. **Decisao de 30/11: a execucao incremental fica manual** (botoes do painel / Run workflow); nenhum workflow tem `schedule:` e o `vercel.json` nao tem cron.
- (Opcional) Exibir `md_meta.precheck_ultimo` no monitor de Clientes MD para mostrar o que a ultima execucao complementou.

## Critical Context
- Repo: `RodrigoMD2025/md_recebimentos_extractor` (NOT `md_extractor`).
- Production: `https://md-recebimentos-extractor.vercel.app/` — Vercel auto-deploys from `main`.
- Local: `http://localhost:3456` — mock auth bypasses Firebase; requires `DATABASE_URL` env var.
- DB has ~3968 recebimentos, 2347 contratos (2121 Ativo / 226 Inativo); view `v_contratos_por_mes` powers the bar chart.
- Ciclo anual confirmado: duracao p25/mediana/p75 = 0/0/11 meses; intervalo mediano entre contratos do mesmo cliente = 366 dias; 40% dos contratos Inativos seguidos de Ativo; 379 de 522 clientes tem 2+ contratos.
- `valor_vencido` usa o **vencimento já passado**, nao `parcelas_em_aberto` (que inclui parcelas futuras e mascara o atraso).
- 2 registros de `recebimentos` sem `codigo_contrato` (R$ 330.853,05 orfaos) nao pertencem a nenhum contrato — falha de extracao conhecida.
- Date calculation: Sunday = `CURRENT_DATE - EXTRACT(DOW FROM CURRENT_DATE)`.

## Recent Changes (24/07)
- **Default sort** changed to `data_termino DESC` (mais recentes primeiro) com `NULLS LAST` (registros sem data no final), usando conversão para data real no `ORDER BY`.
- **Filtro contratante** agora lê o valor do `<input>` ao clicar "Filtrar" (antes só lia após `limparFiltrosContratos()`).
- **Bar chart click filter** (`?mes=MM/YYYY`) implementado — clicar na barra filtra a tabela pelo mês.

## A base nao e um retrato vivo da fonte (achado de 26/09)
- O extrator le **30 registros por execucao** (`pages=1` nas 11 execucoes, 3 inserts em 2 meses). Os 2345 contratos vieram de um carregamento em massa em **24/07/2026**; desde entao entraram 2. "Nao existe contrato novo" so e fato ate 24/07.
- `base_ref` deriva a data de referencia (dia com mais inserts) em vez de fixar, e `dado_desatualizado_possivel` marca onde a view AFIRMA ausencia: contrato **ja terminado** depois da carga e sem sucessao. Exige `termino < CURRENT_DATE` alem de `> base_referencia` — sem isso o flag dispara em todo cliente ativo (contrato com termino em 2027 tem vigencia, nao lacuna). Hoje sao 28 clientes.
- Isso NAO invalida a tese churn=180 dias: os cancelamentos confirmados sairam entre 2020 e 2025, muito antes do corte. Invalida apenas usar "sem contrato vigente" como fato presente.
- **Nao medir durante uma extracao.** Uma medicao feita por volta das 20:00 de 26/09 pegou o lote de `recebimentos` pela metade: `atraso` appeared 45 em vez de 52 e `nao_ativo` 13 em vez de 12, porque alguns contratos ja tinham o `recebimentos` novo e outros nao. Total 518 nos dois casos. Estado estavel: 51/12/9/140 clientes em atraso/renovacao/corte/ciclo.
- 24/07 e' tambem a origem do confundidor `status='Ativo'`: o sistema de origem marca Ativo ate o ultimo dia do ciclo, entao 2347 contratos, e nao 2121, estao Ativo na fonte.

## Painel de contratos: acumulado (16/10)
- O relatorio `?relatorio=1` mostrava so a EXECUCAO (`LIMIT 1`: "8 novos" daquela rodada). Isso nao responde "quantos contratos novos entraram na plataforma", porque o extrator le 30 por vez. Agora o mesmo endpoint devolve `acumulado`, lido da TABELA `contratos` via `criado_em`, nao da `extracoes_contratos`.
- `acumulado`: `total_tabela`, `carga_em` (dia com mais inserts, derivado), `novos_desde_carga`, `primeiro/ultimo_incremental`, `execucoes`, `insert_reportado` e `por_dia` (json_agg).
- O relatorio no menu "Executar" passou a ter UMA linha de 3 cards: `Novos` (contratos da ultima execucao = `inserts`), `Novos desde a carga` e `Execucoes`. Saíram `Atualizados`, `Extraidos` (linha da execucao) e `Total na tabela` (linha do acumulado); `buildContratosStatsHtml` monta essa linha e `buildAcumuladoContratosHtml` ficou so com os detalhes (carga inicial, serie diaria e aviso de divergencia).
- **Divergencia visivel**: as execucoes reportam 38 inserts, a tabela ganhou 37. A execucao id 1 (26/07) diz 2 inserts e nenhum contrato carrega essa data; e ha 1 contrato de 10/08 sem execucao registrando. O painel avisa em vez de esconder.
- Datas sempre com `to_char(..., 'DD/MM/YYYY')` no SQL: `date` do pg vira `Date` JS e `toISOString()` desloca o dia conforme o TZ. Mesmo bug ja pego em `base_referencia`.
- **`data_inicio` e' TEXTO** ('DD/MM/YYYY'). `ORDER BY data_inicio DESC` e' lexicografico e ordena `02/07/2017` acima de `01/07/2026`. Ordenar sempre com `to_date(data_inicio,'DD/MM/YYYY')`. A view ja faz isso (`min(n.inicio)` sobre data convertida), entao o app nunca teve o defeito — so queries ad hoc.
- Estado em 16/10: 2382 contratos, 37 incrementais desde 24/07. Os 7 clientes que estavam em "renovacao pendente" (MD2342/2372/2456/2468/2516/2547/2557) tiveram renovacao extraida em outubro; `nao_ativo` caiu de 12 para 2 (MD2471, MD2376).

## Ordenacao por codigo na tabela de contratos (16/10)
- Clicar no cabecalho "Codigo" ordena a tabela por codigo (`ordenarContratos('codigo')`), DESC na primeira vez (recentes no topo, porque codigo maior = contrato mais novo), invertendo a cada clique. Setinha `▲`/`▼` no `#ct-sort-codigo`. `contratosOrdem` guarda `{coluna,dir}` e alimenta `montarParamsContratos`.
- **`codigo` e' `MD<n>` sem zero-padding**: `ORDER BY codigo DESC` e' lexicografico e poe `MD999` acima de `MD2601`. Ordenar pelo numero: `NULLIF(regexp_replace(codigo,'\D','','g'),'')::bigint`. Feito tanto em `api/contratos.js` quanto em `server_local.js`.
- `limparFiltrosContratos` reseta `contratosOrdem` para o default (`data_termino DESC`). Cache do `app.js` foi para `?v=17`.

## Recent Testing
Basic contratos: 2345 total
mes=07/2026: 14 contratos ending July 2026
semana=1: 3 contratos ending this week
alerta=1: 945 vencidos, 15 em 30 dias, 14 em 60 dias, 3 em 90 dias
order_by=codigo DESC: MD2601 (16/10), MD2600/MD2599 (13/10), MD2598.. (09/10) — recentes no topo
order_by=codigo ASC: MD1, MD2, MD3...; invalid order_by cai no default data_termino

## Clientes Music Delivery (16/11)
- Novo menu lateral "Clientes MD" (`data-section="clientes"`), com cards (Total/Ativos/Inativos/Playlists), filtros (busca por nome/fantasia/CNPJ/e-mail, status, UF), tabela paginada e modal de detalhe (dados cadastrais, endereco, configuracao sazonal, contatos, playlists com link, documentos).
- Dados vem do projeto irmao `../musicdelivery-extractor` (SQLite `musicdelivery.db`, 573 clientes / 5346 playlists / 573 configuracoes). Importados para o Neon pelas tabelas `md_clientes`, `md_configuracoes`, `md_contatos`, `md_documentos`, `md_playlists`, `md_execucoes`, `md_meta`. Schema em `sql/musicdelivery.sql`.
- Import: `node scripts/import-musicdelivery.js [caminho]` (usa `node:sqlite` nativo, sem dep extra; lê `DATABASE_URL` do `.env`). Faz `TRUNCATE` + bulk insert em transacao. Colunas JSON (`filiais_vinculadas`, `checklist_json`, `playlists_listagem_json`, `dados_json`) viram `JSONB`; passar a STRING, nao o objeto JS (o driver pg nao serializa objeto para jsonb).
- API `api/md-clientes.js`: `?stats=1` (contadores + distribuicao por UF), `?id=N` (detalhe), listagem com `busca`/`status`/`estado`/`order_by`/`order_dir`/page/limit. Espelhado em `server_local.js`.
- **UF e' texto sujo na fonte**: 58 valores distintos para 27 UFs (`SP`, `sp`, `SÃO PAULO`, `SAO PAULO`, `São Paulo`, `PARANA`...), 103 em branco. O importador normaliza para `Nome-UF` (`São Paulo-SP`) e grava `NULL` quando o valor nao e UF (ex.: `10`); o bruto segue em `dados_json.campos["Clientes[estado]"]`. O filtro continua sendo igualdade exata e o dropdown sai em ordem alfabetica. Resultado: 25 grupos (24 UFs + em branco).
- `coleta_completa=1` em todos; `status=1` (ativo) em 564, `status=0` em 9. `sazonal=1` em 1 cliente.
- Nao ha execucao do extrator Python pelo dashboard (ele roda local e grava SQLite). Rodar de dentro da Vercel exigiria GitHub Action/worker, como o extrator de recebimentos.
- Cache do `app.js` foi para `?v=18`.

## Clientes MD: playlists detalhadas e historico (17/11)
- O extrator passou a abrir `/playlists/edit/<id>` de cada playlist **unica** (cache global) e gravar metadados, musicas e a tabela "Clientes vinculados a Playlist" em `playlists_detalhes`/`playlist_clientes`. Documentos e configuracao sazonal sairam de vez.
- `--retry-playlists` tenta ao final da execucao as playlists referenciadas que ficaram sem detalhe; o workflow ja usa a flag. Na extracao de 17/11: 573 clientes, 0 erros, 615/625 detalhadas, 5170 vinculos. As 10 restantes (8124, 8369, 8414, 8484, 8525, 8549, 8573, 8645, 8664, 8756) recebem HTTP 500 persistente da origem e seguem sem metadados.
- **`data_criacao` NAO existe em `/playlists/edit/<id>`.** Vem da listagem `/playlists/<offset>` (30/pagina, decrescente por id). `collect_playlist_creation_dates()` roda no fim de `run()` e para quando `min(ids da pagina) <= min(id referenciado)`; grava com UPSERT que so mexe em `data_criacao`, para nao zerar metadados. Cobertura: 625/625.
- `data_vinculacao` (cliente x playlist) e **identica** a `data_criacao` nos 5346 vinculos de hoje, mas e a data que representa "quando a playlist entrou no cliente". O historico do modal ordena por ela: `ORDER BY CASE WHEN data_vinculacao ~ '^[0-9]{2}/[0-9]{2}/[0-9]{4}$' THEN to_date(...) END ASC NULLS LAST, id` — regex de guarda porque a coluna e TEXT. Ordem cronologica crescente.
- Modal do cliente: card "Historico de playlist" com 4 colunas — Codigo / Playlist / Criacao / Musicas. Tipo/Genero, Vinculos, Vinculacao e o selo "nao mesclar" sairam da tabela (o selo foi removido a pedido: irrelevante). `nao_mesclar` continua no banco e na API, so nao e exibido.
- `md_playlist_detalhes` pode ter linha **so com `data_criacao`** (playlist sem metadados). Por isso `?stats=1` conta `WHERE titulo IS NOT NULL` em `playlists_detalhadas`, e a coluna Musicas mostra "—" nesses casos.
- Workflow `.github/workflows/musicdelivery.yml` (Node 24 + Python 3.11) e botao "Extrair Clientes MD"; credenciais reaproveitam `CLIENT_EMAIL`/`CLIENT_SENHA`. `api/github-dispatch-musicdelivery.js` dispara.
- Cache do `app.js` foi para `?v=23`.
- **Normalizacao de UF fica no importador, nao na API.** `normalizarEstado()` em `scripts/import-musicdelivery.js` mapeia sigla e nome (sem acento, case-insensitive) para `Nome-UF`; o filtro e o `GROUP BY` seguem por igualdade exata. Se um dia a origem vier com cidade junto ("SAO PAULO - SP"), o combo nome+sigla ja e tratado; sigla contraditoria cai em branco.

## Clientes MD: custo real da extracao e progresso (30/11)
- **91% do tempo da extracao eram 10 playlists quebradas.** No log `logs_125570821976.zip` (execucao de 30/11): step 6 levou 2h20; 40 clientes que usavam playlists com HTTP 500/connect timeout somaram 98 min, enquanto os outros 533 clientes somaram 5,8 min. Cada playlist falha custava ~2,5 min **por cliente que a referenciava** (8369 sozinha afetava 19 clientes).
- Correcao: `playlist_falhas` (set por execucao) marca a playlist que falhou e os clientes seguintes a pulam; `--retry-playlists` tenta uma vez no final com `retries=1`. Execucao completa projetada: ~20-30 min.
- **`--retry-playlists` nunca recuperava nada** porque a consulta procurava `pd.playlist_id IS NULL`, mas `collect_playlist_creation_dates()` ja criou a linha (com `data_criacao` e `titulo` NULL). Corrigido para `pd.playlist_id IS NULL OR pd.titulo IS NULL`.
- **Progresso/ETA nao vem do GitHub**: a API de runs so diz em qual step o job esta. O extrator grava `--progress-file /tmp/md-progress.json` (etapa/pagina/clientes/playlists) e o workflow roda `scripts/publish-musicdelivery-progress.js` em paralelo, que faz upsert em `md_progresso` (linha unica `id=1`) a cada 3s. Sem secrets novos: usa o mesmo `DATABASE_URL` do import.
- `api/md-progresso.js` devolve `ativo`, `percentual` (clientes feitos/total; fallback por pagina), `eta_segundos` (tempo decorrido / feitos x restantes), `decorrido_segundos`. `ativo=false` quando `finalizado_em` existe ou o heartbeat tem mais de 3 min.
- O monitor casa `run_id` do progresso com o id do run do GitHub para nao exibir linha antiga; `run_id` vem de `GITHUB_RUN_ID` no workflow.
- `fmtDuration` passou a mostrar horas (`1h 45m 56s`); antes `1h45` virava `105m`.
- `clientes_total` durante a execucao e' `paginas_total * 30` (limite superior): a barra chega a ~95% e fecha em 100% no fim, porque a ultima pagina e' parcial (573 de 600). Intencional.
- O publisher define `iniciado_em = EXCLUDED.iniciado_em` (nao `COALESCE`): cada execucao tem seu proprio inicio, senao o cronometro herdava a hora da execucao anterior.
- Cache do `app.js` foi para `?v=25`.

## Clientes MD: preservacao no importador (30/11)
- **O importador (`scripts/import-musicdelivery.js`) faz TRUNCATE de `md_playlist_detalhes`/`md_playlist_clientes` e recarrega do SQLite.** Como o SQLite do CI nasce vazio, uma playlist que falhou na execucao atual chega so com `data_criacao` e apagaria o detalhe bom que ja estava no Neon.
- Correcao: antes do TRUNCATE, le`md_playlist_detalhes WHERE titulo IS NOT NULL` + seus vinculos e reinjeta quando o SQLite traz a playlist com `titulo` NULL **ou nem traz a linha** (caso de `--skip-playlist-details`). Os vinculos preservados so entram para playlists cujo detalhe foi preservado e que nao vieram com vinculos no SQLite.
- JSONB do Neon volta como objeto JS; `JSON.stringify` antes do bulk insert (o driver nao aceita objeto, e `parseJson` em objeto retorna null — isso zeraria `musicas`/`idades`).
- Teste real: copia do SQLite com `7092` (titulo zerado) e `7214` (linha apagada) importada → ambas mantiveram titulo/musicas/vinculos no Neon; log "Preservados N detalhes".
- **Nunca importar o SQLite local de `../musicdelivery-extractor` para o Neon sem conferir a data**: ele era de 17/11 e a producao estava com o dado de 30/11; o import de teste regrediu 1 detalhe/1 vinculo. O caminho certo e' rodar a extracao antes (o banco local e' so um cache).
- `2026-11-30` ficou rodando uma extracao local com o codigo novo para restaurar/atualizar a producao (DB em `/tmp/opencode/md-fresh.db`).
- **Execucao real com o codigo novo (30/11): 51m42s** (573 clientes, 0 erros, 20 paginas). O loop de clientes levou ~40m; o retry final ~11m. O retry recuperou 5 playlists que falharam no meio da listagem (8506, 8564, 8576, 8589, 9087) — prova de que a consulta corrigida funciona. As 10 conhecidas continuaram 500.
- Custo ainda concentrado em poucas playlists: cada tentativa de playlist quebrada custa ~17-35s (connect timeout de 15s + backoff). Para baixar de ~50m, o proximo passo seria encurtar o timeout de conexao ou manter um skip-list de falhas no Neon entre execucoes.
- **`execucoes.finalizado_em` era escrito no `finally`, antes de `collect_playlist_creation_dates()` e do retry** — a execucao de 30/11 ficou registrada como 40m08s quando o relogio marcava 51m42s. Agora `run()` atualiza `execucoes.finalizado_em` e `meta.ultima_execucao` de novo ao final das duas fases.
- Producao restaurada em 30/11: 573 clientes, 5349 playlists (3 novas), 626 detalhes (616 com titulo), 5173 vinculos; `coletado_em` de hoje.

## Clientes MD: extracao incremental por pre-check (30/11)
- **A listagem `/clientes/<offset>` (20 paginas, ~6 s) ja traz os vinculos de playlist de cada cliente**, entao nao e preciso abrir ficha nem playlist para saber o que mudou. Medido em 13 dias (17/11 -> 30/11): 0 clientes novos/removidos, 4 vinculos novos + 1 removido em 3 clientes, 1 playlist nova, 0 alteracoes reais de campo. O pre-check contra a base de 17/11 achou exatamente esses 4+1 em 6,3 s, igual a extracao completa de 50 min.
- **`--incremental`** = pre-check + coleta so dos clientes em `clientes_alvo` + detalhe so das playlists em `playlists_pendentes`. Execucao sem mudancas: ~7 s (era ~50 min). Com 1 cliente alterado: ~7 s (0,4 s no cliente).
- **`--precheck-only`** so le a listagem e grava o plano (`--precheck-file`), sem coletar. `--precheck` roda o pre-check antes de uma extracao completa; `--skip-if-unchanged` pula a coleta se o plano estiver vazio.
- **Campos comparados na listagem**: `nome_listagem`, `responsavel_listagem`, `playlists_listagem`, `forma_envio_listagem`, `observacoes_listagem`, `status_listagem`. Campos que so aparecem na ficha (CNPJ, endereco, banco, datas de contrato) nao sao detectados — por isso o modo completo continua existindo.
- **A celula de playlists da listagem repete linhas vazias** (ex.: id 8807 sem nome duas vezes). `listing_playlist_ids()` descarta nome vazio; sem isso o pre-check acusou 175 vinculos falsos contra 4 reais.
- **Vinculos novos/removidos** sao calculados contra `playlists_cliente`. O cliente alterado e recoletado inteiro (`/clientes/edit` + `/clientes/info`), entao o vinculo removido desaparece.
- **Remocoes de cliente tem duas travas**: listagem incompleta (`--max-pages`, pagina vazia, loop) nao apaga nada; e mais de 10% da base (minimo 20) exige `--allow-mass-removal`. `playlist_clientes` nao tem FK, entao e limpo junto.
- **`playlist_falhas` agora persiste no `meta`** com timestamp; `--playlist-failure-ttl` (168h/7 dias padrao) pula a playlist que falhou recentemente. O `retry_missing_playlists` nao aplica o TTL as falhas da execucao atual (elas ganham a segunda tentativa).
- **`scripts/export-musicdelivery.js`** exporta o Neon para o SQLite antes da extracao (o schema e criado pelo `--init-db` do Python). E o que da base ao modo incremental no CI. `scripts/import-musicdelivery.js` continua fazendo TRUNCATE + reload (a preservacao de detalhe existente segue valendo).
- Workflow: input `modo` (incremental padrao / completo). Incremental exporta do Neon -> roda `--incremental` -> importa. Completo roda `--refresh` sem exportar.
- `md_execucoes` ganhou `clientes_atualizados` (schema + importador). `md_meta.precheck_ultimo` guarda o resumo do ultimo plano para uma futura exibicao no painel.
- **Interface: dois botoes.** "Complementar" (`run-md-btn`) envia `inputs: { modo: "incremental" }` e "Completa (Full)" (`run-md-full-btn`) envia `modo: "completo"`; a API ja repassa `body.inputs` como `client_payload`. O workflow le `client_payload.modo` e o `run-name` mostra o modo. Cache do `app.js` foi para `?v=26` e o CSS para `?v=2`.
- **Primeira execucao incremental real (30/11, run 125733050509):** 20 paginas, 573 clientes, 0 novos/alterados, 10 playlists pendentes; gastou ~10 min so no retry das 10 quebradas e importou 573/5349/626/5173 sem erro. O `playlist_falhas` ficou gravado no Neon; a proxima roda em ~7 s. **O TTL padrao e 168h (7 dias)** para que execucoes seguidas (a cada 1-3 dias) nao repitam o custo das 10 quebradas; a playlist e tentada de novo uma vez por semana.
