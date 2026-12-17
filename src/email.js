// Lê o Gmail (IMAP, só leitura) e procura o código de verificação mais recente de cada streaming.
const tls = require('node:tls');
const net = require('node:net');

const ativo = () => String(process.env.EMAIL_CODIGOS || 'sim').toLowerCase().startsWith('s') && !!process.env.GMAIL_USUARIO && !!process.env.GMAIL_SENHA_APP;
const janelaMin = () => Math.max(2, Number(process.env.EMAIL_JANELA_MIN) || 15);

// Como reconhecer cada streaming: palavras no nome do serviço e domínios de quem envia o e-mail
const STREAMINGS = [
  { id: 'netflix', nome: /netflix/i, de: ['netflix.com'] },
  { id: 'disney', nome: /disney/i, de: ['disneyplus.com', 'disney.com', 'disneyplus.disney.com'] },
  { id: 'prime', nome: /prime|amazon/i, de: ['amazon.com.br', 'amazon.com'] },
  { id: 'hbo', nome: /hbo|max/i, de: ['max.com', 'hbomax.com', 'wbd.com', 'warnerbros.com'] },
];
const streamingDoServico = (nome) => STREAMINGS.find((s) => s.nome.test(String(nome || '')));

// ---------- Cliente IMAP mínimo ----------
function fimDaResposta(buf, tag) {
  let pos = 0;
  while (pos < buf.length) {
    const fim = buf.indexOf('\r\n', pos, 'latin1');
    if (fim < 0) return false;
    const linha = buf.toString('latin1', pos, fim);
    const lit = linha.match(/\{(\d+)\}$/);
    if (lit) {
      const proximo = fim + 2 + Number(lit[1]);
      if (proximo > buf.length) return false;
      pos = proximo; // o resto da linha vem depois do literal
      continue;
    }
    if (linha.startsWith(tag + ' ')) return true;
    pos = fim + 2;
  }
  return false;
}

function abrirImap() {
  const host = process.env.IMAP_HOST || 'imap.gmail.com';
  const porta = Number(process.env.IMAP_PORTA || 993);
  return new Promise((resolve, reject) => {
    const opcoes = { host, port: porta };
    const seguro = !String(process.env.IMAP_SEGURO || 'sim').toLowerCase().startsWith('n');
    const s = !seguro
      ? net.connect(opcoes) : tls.connect({ ...opcoes, servername: host, rejectUnauthorized: process.env.IMAP_CERT_LIVRE !== 'sim' });
    let buf = Buffer.alloc(0); let espera = null; let n = 0;
    const timer = setTimeout(() => { s.destroy(); reject(new Error('Gmail demorou demais para responder')); }, 25000);
    s.on('data', (d) => { buf = Buffer.concat([buf, d]); if (espera) espera(); });
    s.on('error', (e) => { clearTimeout(timer); reject(e); });
    const esperar = (cond) => new Promise((ok, no) => {
      const ver = () => { if (cond()) { espera = null; ok(); } };
      espera = ver; s.once('close', () => no(new Error('Conexão com o Gmail caiu'))); ver();
    });
    const cliente = {
      async cmd(texto) {
        const tag = 'A' + (++n);
        buf = Buffer.alloc(0);
        s.write(`${tag} ${texto}\r\n`);
        await esperar(() => fimDaResposta(buf, tag));
        const resp = buf; buf = Buffer.alloc(0);
        const ultima = resp.toString('latin1').split('\r\n').filter((l) => l.startsWith(tag + ' ')).pop() || '';
        if (!/^\S+ OK/i.test(ultima)) throw new Error(`IMAP: ${ultima.replace(tag + ' ', '').slice(0, 120)}`);
        return resp;
      },
      fechar() { clearTimeout(timer); try { s.write('Z LOGOUT\r\n'); } catch {} s.destroy(); },
    };
    s.once(seguro ? 'secureConnect' : 'connect', async () => {
      try { await esperar(() => buf.indexOf('\r\n') >= 0); buf = Buffer.alloc(0); resolve(cliente); } catch (e) { reject(e); }
    });
  });
}

// Separa os "literais" ({n}\r\n....) do resto da resposta FETCH
function separarLiterais(resp) {
  const textos = []; const literais = []; let pos = 0; let atual = '';
  while (pos < resp.length) {
    const fim = resp.indexOf('\r\n', pos, 'latin1');
    const linhaFim = fim < 0 ? resp.length : fim;
    const linha = resp.toString('latin1', pos, linhaFim);
    const lit = linha.match(/^(.*)\{(\d+)\}$/s);
    if (lit && fim >= 0) {
      const tam = Number(lit[2]); const ini = fim + 2;
      atual += lit[1] + `\u0000${literais.length}\u0000`;
      literais.push(resp.subarray(ini, ini + tam));
      pos = ini + tam; continue;
    }
    atual += linha + '\r\n';
    pos = fim < 0 ? resp.length : fim + 2;
  }
  textos.push(atual);
  return { esqueleto: textos[0], literais };
}

// ---------- Leitura e decodificação de e-mails ----------
const MESES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dataImap = (d) => `${d.getDate()}-${MESES[d.getMonth()]}-${d.getFullYear()}`;

function decodificar(buf, codificacao, charset) {
  const enc = String(codificacao || '').trim().toLowerCase();
  let bytes;
  if (enc === 'base64') bytes = Buffer.from(buf.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  else if (enc === 'quoted-printable') {
    const s = buf.toString('latin1').replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    bytes = Buffer.from(s, 'latin1');
  } else bytes = buf;
  const cs = String(charset || 'utf-8').toLowerCase();
  try { return new TextDecoder(/8859|latin|1252/.test(cs) ? 'windows-1252' : 'utf-8').decode(bytes); } catch { return bytes.toString('utf8'); }
}

function cabecalhos(texto) {
  const h = {}; const desdobrado = texto.replace(/\r?\n[ \t]+/g, ' ');
  for (const l of desdobrado.split(/\r?\n/)) { const i = l.indexOf(':'); if (i > 0) h[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim(); }
  return h;
}

function decodificarCabecalho(v) {
  return String(v || '').replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_, cs, e, t) => {
    try {
      const bytes = e.toLowerCase() === 'b' ? Buffer.from(t, 'base64') : Buffer.from(t.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
      return new TextDecoder(/8859|latin|1252/i.test(cs) ? 'windows-1252' : 'utf-8').decode(bytes);
    } catch { return t; }
  }).replace(/\?=\s+=\?/g, '');
}

// Devolve o texto (e os links) de um corpo MIME, com várias partes ou uma só
function corpoDoEmail(cab, corpo) {
  const tipo = cab['content-type'] || 'text/plain';
  const bound = tipo.match(/boundary="?([^";\s]+)"?/i);
  const saida = { texto: '', links: [] };
  const juntar = (t, html) => {
    if (html) { for (const m of t.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) saida.links.push(m[1].replace(/&amp;/g, '&')); }
    saida.texto += '\n' + (html ? htmlParaTexto(t) : t);
  };
  const processar = (cabParte, buf) => {
    const t = cabParte['content-type'] || 'text/plain';
    const b = t.match(/boundary="?([^";\s]+)"?/i);
    if (b && /multipart/i.test(t)) return partes(buf, b[1]);
    if (/text\/(plain|html)/i.test(t)) juntar(decodificar(buf, cabParte['content-transfer-encoding'], (t.match(/charset="?([^";\s]+)/i) || [])[1]), /html/i.test(t));
  };
  const partes = (buf, bd) => {
    const bruto = buf.toString('latin1');
    for (const pedaco of bruto.split('--' + bd).slice(1)) {
      if (pedaco.startsWith('--')) break;
      const i = pedaco.search(/\r?\n\r?\n/);
      if (i < 0) continue;
      const hp = cabecalhos(pedaco.slice(0, i));
      const sep = pedaco.slice(i).match(/^\r?\n\r?\n/)[0].length;
      processar(hp, Buffer.from(pedaco.slice(i + sep), 'latin1'));
    }
  };
  if (bound && /multipart/i.test(tipo)) partes(corpo, bound[1]);
  else processar(cab, corpo);
  return saida;
}

function htmlParaTexto(h) {
  return h.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|h\d|li|td)>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d))).replace(/[ \t\u00a0]+/g, ' ').replace(/\n\s*\n+/g, '\n');
}

// Acha o código (4 a 8 dígitos) perto de palavras como "código", ou sozinho numa linha
function acharCodigo(texto) {
  const perto = texto.match(/(?:c[oó]digo|code|senha|password|otp|verifica[cç][aã]o|verification)[^0-9\n]{0,80}(?:\n\s*)?\b(\d{4,8})\b/i);
  if (perto) return perto[1];
  const sozinho = texto.match(/(?:^|\n)\s*(\d{4,8})\s*(?:\n|$)/);
  if (sozinho) return sozinho[1];
  // dígitos em caixinhas separadas ("4 8 2 9 1 3")
  const separados = texto.match(/(?:^|\n)\s*((?:\d\s+){3,7}\d)\s*(?:\n|$)/);
  return separados ? separados[1].replace(/\s+/g, '') : null;
}

function acharLink(links, dominios) {
  return links.find((l) => /^https:\/\//i.test(l) && dominios.some((d) => new RegExp(`^https://([a-z0-9-]+\\.)*${d.replace(/\./g, '\\.')}/`, 'i').test(l))
    && /verify|travel|household|update-primary|confirm|device|code|otp|accept|approve/i.test(l)) || null;
}

// Procura o e-mail mais recente (dentro da janela) com código ou link de confirmação
async function buscarCodigo(streaming) {
  const cli = await abrirImap();
  try {
    await cli.cmd(`LOGIN "${process.env.GMAIL_USUARIO.replace(/["\\]/g, '')}" "${process.env.GMAIL_SENHA_APP.replace(/\s/g, '').replace(/["\\]/g, '')}"`);
    await cli.cmd('SELECT INBOX');
    const desde = dataImap(new Date(Date.now() - (janelaMin() + 1440) * 60000));
    const uids = new Set();
    for (const d of streaming.de) {
      const r = (await cli.cmd(`UID SEARCH SINCE ${desde} FROM "${d}"`)).toString('latin1');
      for (const m of r.matchAll(/\* SEARCH([\d ]*)/g)) for (const x of m[1].trim().split(/\s+/)) if (x) uids.add(Number(x));
    }
    const ultimos = [...uids].sort((a, b) => b - a).slice(0, 6);
    console.log(`[email] ${streaming.id}: ${uids.size} e-mail(s) dos remetentes ${streaming.de.join(', ')} desde ontem`);
    if (!ultimos.length) return null;
    const resp = await cli.cmd(`UID FETCH ${ultimos.join(',')} (UID INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM SUBJECT CONTENT-TYPE CONTENT-TRANSFER-ENCODING)] BODY.PEEK[TEXT])`);
    const { esqueleto, literais } = separarLiterais(resp);
    const achados = [];
    for (const bloco of esqueleto.split(/\r\n\* /)) {
      const dt = bloco.match(/INTERNALDATE "([^"]+)"/); if (!dt) continue;
      const lits = [...bloco.matchAll(/\u0000(\d+)\u0000/g)].map((m) => literais[Number(m[1])]);
      if (lits.length < 2) continue;
      const quando = new Date(dt[1].replace(/^(\d+)-(\w+)-(\d+) /, '$1 $2 $3 '));
      const cab = cabecalhos(lits[0].toString('latin1'));
      const idade = Math.round((Date.now() - quando.getTime()) / 60000);
      if (!(idade <= janelaMin())) { console.log(`[email] ${streaming.id}: ignorado (chegou há ${idade} min, fora da janela de ${janelaMin()}) de ${(cab.from || '').replace(/^.*</, '<')}`); continue; }
      const { texto, links } = corpoDoEmail(cab, lits[1]);
      const assunto = decodificarCabecalho(cab.subject);
      const codigo = acharCodigo(assunto + '\n' + texto);
      const link = codigo ? null : acharLink(links, streaming.de);
      console.log(`[email] ${streaming.id}: e-mail de ${(cab.from || '').replace(/^.*</, '<')} (há ${idade} min) assunto "${assunto.slice(0, 60)}" -> ${codigo ? 'código achado' : link ? 'link achado' : 'NENHUM código nem link no texto (' + texto.replace(/\s+/g, ' ').trim().length + ' caracteres lidos)'}`);
      if (codigo || link) achados.push({ quando, assunto, codigo, link });
    }
    achados.sort((a, b) => b.quando - a.quando);
    return achados[0] || null;
  } finally { cli.fechar(); }
}

// ---------- Envio de e-mail (SMTP do Gmail, só para o dono: alertas e backup) ----------
// anexos: [{ nome, dados (Buffer), tipo }]
const b64linhas = (buf) => buf.toString('base64').replace(/(.{76})/g, '$1\r\n');
function montarMensagem({ de, para, assunto, texto, anexos = [] }) {
  const limpo = (x) => String(x).replace(/[\r\n<>]/g, '');
  const cab = `From: ${limpo(de)}\r\nTo: ${limpo(para)}\r\nSubject: =?UTF-8?B?${Buffer.from(assunto).toString('base64')}?=\r\nDate: ${new Date().toUTCString()}\r\nMIME-Version: 1.0\r\n`;
  const corpoTexto = b64linhas(Buffer.from(String(texto), 'utf8'));
  if (!anexos.length) return `${cab}Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${corpoTexto}`;
  const limite = 'gs-' + require('node:crypto').randomBytes(12).toString('hex');
  let m = `${cab}Content-Type: multipart/mixed; boundary="${limite}"\r\n\r\n--${limite}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${corpoTexto}\r\n`;
  for (const a of anexos) {
    const nome = String(a.nome).replace(/[^\w.-]/g, '_');
    m += `--${limite}\r\nContent-Type: ${a.tipo || 'application/octet-stream'}; name="${nome}"\r\nContent-Disposition: attachment; filename="${nome}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64linhas(a.dados)}\r\n`;
  }
  return m + `--${limite}--`;
}
// Pode mandar e-mail: usuário e senha de app do Gmail preenchidos (não depende de EMAIL_CODIGOS)
const podeEnviar = () => !!process.env.GMAIL_USUARIO && !!process.env.GMAIL_SENHA_APP;
function enviarEmail(para, assunto, texto, anexos = []) {
  const host = process.env.SMTP_HOST || 'smtp.gmail.com';
  const porta = Number(process.env.SMTP_PORTA || 465);
  const seguro = !String(process.env.SMTP_SEGURO || 'sim').toLowerCase().startsWith('n');
  const de = process.env.GMAIL_USUARIO;
  const limpo = (x) => String(x).replace(/[\r\n<>]/g, '');
  return new Promise((resolve, reject) => {
    const s = seguro ? tls.connect({ host, port: porta, servername: host, rejectUnauthorized: process.env.IMAP_CERT_LIVRE !== 'sim' }) : net.connect({ host, port: porta });
    const tamanho = anexos.reduce((t, a) => t + a.dados.length, 0);
    const timer = setTimeout(() => { s.destroy(); reject(new Error('SMTP demorou demais')); }, 25000 + Math.ceil(tamanho / 50000) * 1000); // anexo grande: mais tempo
    let buf = ''; let esperando = null;
    s.on('data', (d) => { buf += d.toString('latin1'); if (esperando) esperando(); });
    s.on('error', (e) => { clearTimeout(timer); reject(e); });
    const resposta = () => new Promise((ok, no) => {
      const ver = () => {
        const linhas = buf.split('\r\n'); 
        const fim = linhas.findIndex((l) => /^\d{3} /.test(l));
        if (fim >= 0) { const r = linhas.slice(0, fim + 1).join('\n'); buf = linhas.slice(fim + 1).join('\r\n'); esperando = null; ok(r); }
      };
      esperando = ver; s.once('close', () => no(new Error('Conexão SMTP caiu'))); ver();
    });
    const passo = async (cmd, esperado) => {
      if (cmd !== null) s.write(cmd + '\r\n');
      const r = await resposta();
      if (!r.startsWith(esperado)) throw new Error(`SMTP: ${r.replace(/\s+/g, ' ').slice(0, 120)}`);
    };
    (async () => {
      try {
        await passo(null, '220');
        await passo('EHLO gestor', '250');
        await passo('AUTH LOGIN', '334');
        await passo(Buffer.from(de).toString('base64'), '334');
        await passo(Buffer.from(process.env.GMAIL_SENHA_APP.replace(/\s/g, '')).toString('base64'), '235');
        await passo(`MAIL FROM:<${limpo(de)}>`, '250');
        await passo(`RCPT TO:<${limpo(para)}>`, '250');
        await passo('DATA', '354');
        await passo(montarMensagem({ de, para, assunto, texto, anexos }) + '\r\n.', '250');
        s.write('QUIT\r\n'); clearTimeout(timer); s.destroy(); resolve();
      } catch (e) { clearTimeout(timer); s.destroy(); reject(e); }
    })();
  });
}

module.exports = { enviarEmail, montarMensagem, podeEnviar, ativo, streamingDoServico, buscarCodigo, janelaMin, STREAMINGS, acharCodigo, corpoDoEmail };
