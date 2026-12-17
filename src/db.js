// Banco de dados SQLite (embutido no Node 22+, sem instalar nada)
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(path.join(DATA_DIR, 'comprovantes'), { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'gestor.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS servicos (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  nome          TEXT NOT NULL,               -- ex: "Netflix 1"
  plataforma    TEXT,                        -- ex: "Netflix"
  custo_mensal  REAL NOT NULL DEFAULT 0,     -- quanto você paga
  dia_cobranca  INTEGER NOT NULL DEFAULT 1,  -- dia que cobra no seu cartão
  vagas         INTEGER NOT NULL DEFAULT 4,
  login         TEXT,
  observacao    TEXT,
  ativo         INTEGER NOT NULL DEFAULT 1,
  criado_em     TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS membros (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  nome            TEXT NOT NULL,
  telefone        TEXT NOT NULL,             -- só dígitos com DDI: 5511999998888
  servico_id      INTEGER NOT NULL REFERENCES servicos(id),
  valor           REAL NOT NULL,             -- quanto o cliente paga por mês
  dia_vencimento  INTEGER NOT NULL DEFAULT 10,
  no_grupo        INTEGER NOT NULL DEFAULT 1, -- está no grupo / tem acesso
  ativo           INTEGER NOT NULL DEFAULT 1,
  observacao      TEXT,
  criado_em       TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS pagamentos (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  membro_id            INTEGER NOT NULL REFERENCES membros(id) ON DELETE CASCADE,
  competencia          TEXT NOT NULL,        -- "2026-12"
  valor                REAL NOT NULL,
  vencimento           TEXT NOT NULL,        -- "2026-12-10"
  status               TEXT NOT NULL DEFAULT 'pendente', -- pendente | comprovante | pago | isento
  pago_em              TEXT,
  comprovante_arquivo  TEXT,
  avisos               TEXT NOT NULL DEFAULT '{}', -- quais mensagens já foram enviadas
  UNIQUE (membro_id, competencia)
);

CREATE TABLE IF NOT EXISTS custos (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  servico_id   INTEGER NOT NULL REFERENCES servicos(id) ON DELETE CASCADE,
  competencia  TEXT NOT NULL,
  valor        REAL NOT NULL,
  UNIQUE (servico_id, competencia)
);

-- Pessoas que criaram cadastro pela área do cliente (ainda sem plano)
CREATE TABLE IF NOT EXISTS cadastros (
  telefone  TEXT PRIMARY KEY,
  nome      TEXT NOT NULL,
  criado_em TEXT DEFAULT (datetime('now','localtime'))
);

-- Comunicados em massa enviados pelo painel
CREATE TABLE IF NOT EXISTS comunicados (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  criado_em TEXT DEFAULT (datetime('now','localtime')),
  alvo      TEXT NOT NULL,
  texto     TEXT NOT NULL,
  total     INTEGER NOT NULL DEFAULT 0,
  enviados  INTEGER NOT NULL DEFAULT 0,
  falhas    INTEGER NOT NULL DEFAULT 0,
  status    TEXT NOT NULL DEFAULT 'enviando'   -- enviando | concluido | interrompido
);

-- Pedidos de ajuda feitos pelo cliente na área dele
CREATE TABLE IF NOT EXISTS chamados (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  membro_id    INTEGER NOT NULL REFERENCES membros(id),
  categoria    TEXT NOT NULL,
  texto        TEXT,
  status       TEXT NOT NULL DEFAULT 'aberto',  -- aberto | resolvido
  criado_em    TEXT DEFAULT (datetime('now','localtime')),
  resolvido_em TEXT
);

CREATE TABLE IF NOT EXISTS indicacoes (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  indicador_id INTEGER NOT NULL REFERENCES membros(id),
  indicado_id  INTEGER NOT NULL UNIQUE REFERENCES membros(id),
  status       TEXT NOT NULL DEFAULT 'aguardando',  -- aguardando | ganha | aplicada | cancelada
  desconto     REAL,
  pagamento_id INTEGER,
  criado_em    TEXT DEFAULT (datetime('now','localtime')),
  aplicada_em  TEXT
);

CREATE TABLE IF NOT EXISTS atividade (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  quando   TEXT DEFAULT (datetime('now','localtime')),
  origem   TEXT NOT NULL,                    -- painel | bot | whatsapp | cliente
  texto    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_atividade_quando ON atividade (id DESC);

CREATE TABLE IF NOT EXISTS mensagens (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  quando     TEXT DEFAULT (datetime('now','localtime')),
  direcao    TEXT NOT NULL,                  -- enviada | recebida
  telefone   TEXT,
  tipo       TEXT,
  conteudo   TEXT,
  ok         INTEGER DEFAULT 1,
  erro       TEXT
);

-- Pix gerados pelo Mercado Pago (sem chave estrangeira de propósito: detecta Pix pago de cliente apagado)
CREATE TABLE IF NOT EXISTS pix_cobrancas (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  pagamento_id INTEGER NOT NULL,
  pagamento_ids TEXT,                            -- "12,13" quando um Pix cobre vários pagamentos do mesmo cliente
  order_id     TEXT UNIQUE NOT NULL,
  qr           TEXT NOT NULL,
  valor        REAL NOT NULL,
  expira       TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'aberta',   -- aberta | paga | expirada | cancelada
  criado_em    TEXT DEFAULT (datetime('now','localtime'))
);

-- Área do cliente: código de acesso por WhatsApp (só o hash é guardado) e sessões (só o hash do token)
CREATE TABLE IF NOT EXISTS cliente_codigos (
  telefone    TEXT PRIMARY KEY,
  hash        TEXT NOT NULL,
  expira      TEXT NOT NULL,
  tentativas  INTEGER NOT NULL DEFAULT 0,
  criado_em   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cliente_sessoes (
  token_hash  TEXT PRIMARY KEY,
  telefone    TEXT NOT NULL,
  expira      TEXT NOT NULL,
  criado_em   TEXT NOT NULL
);

-- Lista de espera para vagas livres
CREATE TABLE IF NOT EXISTS espera (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  nome        TEXT NOT NULL,
  telefone    TEXT NOT NULL,
  servico_id  INTEGER,
  origem      TEXT NOT NULL DEFAULT 'painel',
  status      TEXT NOT NULL DEFAULT 'aguardando',  -- aguardando | avisado | entrou | removido
  criado_em   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  avisado_em  TEXT
);
-- Pedidos de pausa ou cancelamento feitos pelo cliente
CREATE TABLE IF NOT EXISTS solicitacoes (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  membro_id    INTEGER NOT NULL,
  tipo         TEXT NOT NULL,                      -- pausa | cancelamento
  meses        INTEGER,
  motivo       TEXT,
  status       TEXT NOT NULL DEFAULT 'pendente',   -- pendente | aprovada | recusada | retirada
  criado_em    TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  resolvido_em TEXT
);

-- Sessões do painel encerradas pelo botão Sair (só o hash do cookie, até a validade dele)
CREATE TABLE IF NOT EXISTS painel_revogadas (
  hash   TEXT PRIMARY KEY,
  expira INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS config (
  chave TEXT PRIMARY KEY,
  valor TEXT
);
`);

// Atualizações de estrutura para bancos já existentes
const colunas = db.prepare('PRAGMA table_info(servicos)').all().map((c) => c.name);
if (!colunas.includes('grupo_jid')) db.exec('ALTER TABLE servicos ADD COLUMN grupo_jid TEXT'); // grupo do WhatsApp vinculado

const colsServ = db.prepare('PRAGMA table_info(servicos)').all().map((c) => c.name);
if (!colsServ.includes('preco_oficial')) db.exec('ALTER TABLE servicos ADD COLUMN preco_oficial REAL');  // preço individual oficial (para mostrar a economia)
if (!colsServ.includes('senha')) db.exec('ALTER TABLE servicos ADD COLUMN senha TEXT');                  // senha da conta (aparece na área do cliente)
if (!colsServ.includes('link_convite')) db.exec('ALTER TABLE servicos ADD COLUMN link_convite TEXT');             // convite por link (Spotify Família, YouTube Premium...), guardado criptografado
if (!db.prepare('PRAGMA table_info(cadastros)').all().some((c) => c.name === 'indicado_por')) db.exec('ALTER TABLE cadastros ADD COLUMN indicado_por TEXT'); // telefone de quem indicou
if (!db.prepare('PRAGMA table_info(pagamentos)').all().some((c) => c.name === 'prorrogado_ate')) db.exec('ALTER TABLE pagamentos ADD COLUMN prorrogado_ate TEXT'); // prazo extra combinado com o cliente
if (!db.prepare('PRAGMA table_info(servicos)').all().some((c) => c.name === 'contas')) db.exec('ALTER TABLE servicos ADD COLUMN contas TEXT'); // várias contas (login/senha) por grupo, em JSON
if (!db.prepare('PRAGMA table_info(servicos)').all().some((c) => c.name === 'valor_membro')) db.exec('ALTER TABLE servicos ADD COLUMN valor_membro REAL'); // valor mensal cobrado de cada membro, definido por você
if (!colsServ.includes('senha_alterada_em')) db.exec('ALTER TABLE servicos ADD COLUMN senha_alterada_em TEXT');
const colsMem = db.prepare('PRAGMA table_info(membros)').all().map((c) => c.name);
if (!colsMem.includes('pausa_de')) db.exec('ALTER TABLE membros ADD COLUMN pausa_de TEXT');        // primeira competência pausada (AAAA-MM)
if (!colsMem.includes('pausado_ate')) db.exec('ALTER TABLE membros ADD COLUMN pausado_ate TEXT');  // última competência pausada
if (!colsMem.includes('encerra_em')) db.exec('ALTER TABLE membros ADD COLUMN encerra_em TEXT');    // data em que o cancelamento aprovado vale
if (!colsMem.includes('aguarda_pagamento')) db.exec('ALTER TABLE membros ADD COLUMN aguarda_pagamento INTEGER NOT NULL DEFAULT 0'); // entrou pela área do cliente e ainda não pagou
if (!colsMem.includes('saiu_em')) {
  db.exec('ALTER TABLE membros ADD COLUMN saiu_em TEXT');      // data em que deixou de ser cliente (AAAA-MM-DD)
  db.exec('ALTER TABLE membros ADD COLUMN saiu_motivo TEXT');  // cancelou | removido | nao_pagou
  // Quem já tinha saído: usa a data do cancelamento aprovado, quando existe; os demais ficam sem data (não entram nos indicadores)
  db.exec(`UPDATE membros SET saiu_em = encerra_em, saiu_motivo = 'cancelou' WHERE ativo = 0 AND encerra_em IS NOT NULL`);
}
if (!colsMem.includes('convite_enviado_em')) db.exec('ALTER TABLE membros ADD COLUMN convite_enviado_em TEXT'); // quando o link de convite foi enviado
const colsCom = db.prepare('PRAGMA table_info(comunicados)').all().map((c) => c.name);
if (!colsCom.includes('agendado_para')) db.exec('ALTER TABLE comunicados ADD COLUMN agendado_para TEXT'); // "AAAA-MM-DDTHH:MM" no horário local; vazio = envio imediato
if (!colsCom.includes('alvo_ref')) db.exec('ALTER TABLE comunicados ADD COLUMN alvo_ref TEXT');           // todos | id do grupo | membro:ID (para montar a lista na hora do envio)
if (!colsCom.includes('nota')) db.exec('ALTER TABLE comunicados ADD COLUMN nota TEXT');                   // motivo de não ter saído
const colsPix = db.prepare('PRAGMA table_info(pix_cobrancas)').all().map((c) => c.name);
if (!colsPix.includes('pagamento_ids')) db.exec('ALTER TABLE pix_cobrancas ADD COLUMN pagamento_ids TEXT');

const q = (sql) => db.prepare(sql);

// Executa várias gravações como uma só: ou entram todas, ou nenhuma (se der erro no meio, desfaz).
// Só para código síncrono: não use await dentro. Chamadas aninhadas viram parte da transação de fora.
let profundidade = 0;
function transacao(fn) {
  if (profundidade > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  profundidade++;
  try {
    const r = fn();
    if (r && typeof r.then === 'function') throw new Error('transacao() não aceita função assíncrona');
    db.exec('COMMIT');
    return r;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  } finally { profundidade--; }
}

function getConfig(chave) {
  const r = q('SELECT valor FROM config WHERE chave = ?').get(chave);
  return r ? r.valor : null;
}
function setConfig(chave, valor) {
  q('INSERT INTO config (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor').run(chave, String(valor));
}

// Mensagens que não saíram porque o WhatsApp estava desconectado: reenviadas quando a conexão volta
db.exec(`CREATE TABLE IF NOT EXISTS fila_envio (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telefone TEXT NOT NULL,
  tipo TEXT NOT NULL,
  resumo TEXT NOT NULL,
  chamada TEXT NOT NULL,
  criado_em TEXT NOT NULL,
  expira_em TEXT NOT NULL,
  tentativas INTEGER NOT NULL DEFAULT 0
)`);

function logMensagem({ direcao, telefone, tipo, conteudo, ok = 1, erro = null }) {
  q('INSERT INTO mensagens (direcao, telefone, tipo, conteudo, ok, erro) VALUES (?,?,?,?,?,?)')
    .run(direcao, telefone || null, tipo || null, conteudo ? String(conteudo).slice(0, 1000) : null, ok ? 1 : 0, erro);
}

// Cópia consistente do banco (segura mesmo com o sistema em uso). O arquivo de destino não pode existir.
function copiarBanco(destino) {
  db.exec(`VACUUM INTO '${destino.replace(/'/g, "''")}'`);
}

// Apaga o histórico de mensagens antigas (tem telefone e conteúdo das conversas)
function limparMensagens(dias = 90) {
  q("DELETE FROM mensagens WHERE quando < datetime('now','localtime', ?)").run(`-${Math.max(7, Math.round(dias))} days`);
}

module.exports = { db, q, transacao, getConfig, setConfig, logMensagem, limparMensagens, copiarBanco, DATA_DIR };
