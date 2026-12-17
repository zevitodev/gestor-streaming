// Cobrança Pix pelo Mercado Pago (API de Orders). Cada mensalidade vira um Pix com valor e prazo próprios.
const crypto = require('node:crypto');

const API = () => (process.env.MP_API_URL || 'https://api.mercadopago.com').replace(/\/$/, '');
const token = () => process.env.MP_ACCESS_TOKEN || '';

// Ligado quando há token e PIX_AUTOMATICO não é "nao"
const ativo = () => !!token() && !String(process.env.PIX_AUTOMATICO || 'sim').toLowerCase().startsWith('n');

async function chamar(metodo, caminho, corpo) {
  const headers = { Authorization: `Bearer ${token()}`, accept: 'application/json' };
  if (corpo) { headers['Content-Type'] = 'application/json'; headers['X-Idempotency-Key'] = crypto.randomUUID(); }
  const r = await fetch(API() + caminho, { method: metodo, headers, body: corpo ? JSON.stringify(corpo) : undefined, signal: AbortSignal.timeout(15000) });
  const texto = await r.text();
  let dados; try { dados = JSON.parse(texto); } catch { dados = {}; }
  if (!r.ok) throw new Error(`Mercado Pago ${r.status}: ${(dados.message || dados.errors?.[0]?.message || texto).toString().slice(0, 200)}`);
  return dados;
}

// Duração ISO 8601 (ex.: P10D) entre 1 e 29 dias
function expiracao() {
  const d = Math.min(29, Math.max(1, Math.round(Number(process.env.MP_EXPIRACAO_DIAS || 10)) || 10));
  return { dias: d, iso: `P${d}D` };
}

async function criarOrdem({ referencia, valor, descricao }) {
  const v = Number(valor).toFixed(2);
  const exp = expiracao();
  const o = await chamar('POST', '/v1/orders', {
    type: 'online',
    total_amount: v,
    external_reference: referencia,
    processing_mode: 'automatic',
    description: descricao ? String(descricao).slice(0, 150) : undefined,
    payer: { email: process.env.MP_EMAIL_PAGADOR || 'cliente@email.com' },
    transactions: { payments: [{ amount: v, payment_method: { id: 'pix', type: 'bank_transfer' }, expiration_time: exp.iso }] },
  });
  const pg = o.transactions?.payments?.[0];
  const qr = pg?.payment_method?.qr_code;
  if (!o.id || !qr) throw new Error('Mercado Pago não devolveu o código Pix');
  return { orderId: String(o.id), qr, expira: new Date(Date.now() + exp.dias * 86400000).toISOString() };
}

async function consultarOrdem(orderId) {
  const o = await chamar('GET', `/v1/orders/${encodeURIComponent(orderId)}`);
  const detalhe = o.status_detail || o.transactions?.payments?.[0]?.status_detail || '';
  const pago = o.status === 'processed' && ['accredited', 'partially_refunded'].includes(detalhe);
  return { status: o.status, detalhe, pago, cancelada: o.status === 'canceled' || o.status === 'expired', referencia: o.external_reference };
}

// Assinatura do webhook (cabeçalho x-signature: "ts=...,v1=..."). Só é exigida quando MP_WEBHOOK_SECRET está no .env
// (a "assinatura secreta" mostrada na tela de Webhooks da aplicação no Mercado Pago).
// Texto assinado: "id:<data.id da URL>;request-id:<x-request-id>;ts:<ts>;" (partes ausentes são omitidas), HMAC-SHA256 em hex.
// Devolve true (válida), false (inválida) ou null (segredo não configurado: não dá para conferir).
function assinaturaWebhookValida({ segredo = process.env.MP_WEBHOOK_SECRET, xSignature, xRequestId, dataId, toleranciaSeg = 0 } = {}) {
  segredo = String(segredo || '').trim();
  if (!segredo) return null;
  const partes = Object.fromEntries(String(xSignature || '').split(',').map((p) => p.split('=').map((x) => x.trim())).filter((p) => p.length === 2));
  const ts = partes.ts; const v1 = partes.v1;
  if (!ts || !v1 || !/^[a-f0-9]{64}$/i.test(v1)) return false;
  if (toleranciaSeg > 0) {
    const segundos = Number(ts) > 1e11 ? Number(ts) / 1000 : Number(ts); // aceita ts em segundos ou milissegundos
    if (!Number.isFinite(segundos) || Math.abs(Date.now() / 1000 - segundos) > toleranciaSeg) return false;
  }
  let id = String(dataId || '');
  if (/^[a-z0-9]+$/i.test(id)) id = id.toLowerCase();
  const manifesto = (id ? `id:${id};` : '') + (xRequestId ? `request-id:${xRequestId};` : '') + `ts:${ts};`;
  const esperado = crypto.createHmac('sha256', segredo).update(manifesto).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(v1.toLowerCase()));
}

module.exports = { ativo, criarOrdem, consultarOrdem, assinaturaWebhookValida };
