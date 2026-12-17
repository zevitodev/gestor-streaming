// Gerador de QR Code (modo byte, correção de erro M), sem dependências.
// Uso: window.QR.svg("texto") devolve um elemento <svg> pronto para a página.
(function () {
  'use strict';
  // Tabelas do padrão QR para o nível M, indexadas pela versão (1 a 40)
  const ECC_POR_BLOCO = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
  const NUM_BLOCOS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];

  const bit = (x, i) => ((x >>> i) & 1) !== 0;

  function modulosBrutos(v) {
    let r = (16 * v + 128) * v + 64;
    if (v >= 2) { const a = Math.floor(v / 7) + 2; r -= (25 * a - 10) * a - 55; if (v >= 7) r -= 36; }
    return r;
  }
  const palavrasDeDados = (v) => Math.floor(modulosBrutos(v) / 8) - ECC_POR_BLOCO[v] * NUM_BLOCOS[v];

  function mulGF(x, y) { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; } return z; }
  function divisorRS(grau) {
    const r = new Array(grau).fill(0); r[grau - 1] = 1; let raiz = 1;
    for (let i = 0; i < grau; i++) { for (let j = 0; j < grau; j++) { r[j] = mulGF(r[j], raiz); if (j + 1 < grau) r[j] ^= r[j + 1]; } raiz = mulGF(raiz, 2); }
    return r;
  }
  function restoRS(dados, div) {
    const r = div.map(() => 0);
    for (const b of dados) { const f = b ^ r.shift(); r.push(0); div.forEach((c, i) => { r[i] ^= mulGF(c, f); }); }
    return r;
  }
  function comEcc(dados, v) {
    const nb = NUM_BLOCOS[v], eb = ECC_POR_BLOCO[v], bruto = Math.floor(modulosBrutos(v) / 8);
    const curtos = nb - (bruto % nb), tamCurto = Math.floor(bruto / nb), div = divisorRS(eb), blocos = [];
    for (let i = 0, k = 0; i < nb; i++) {
      const d = dados.slice(k, k + tamCurto - eb + (i < curtos ? 0 : 1)); k += d.length;
      const e = restoRS(d, div); if (i < curtos) d.push(0); blocos.push(d.concat(e));
    }
    const saida = [];
    for (let i = 0; i < blocos[0].length; i++) blocos.forEach((b, j) => { if (i !== tamCurto - eb || j >= curtos) saida.push(b[i]); });
    return saida;
  }

  function posicoesAlinhamento(v) {
    if (v === 1) return [];
    const n = Math.floor(v / 7) + 2, tam = v * 4 + 17;
    const passo = v === 32 ? 26 : Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2;
    const r = [6];
    for (let p = tam - 7; r.length < n; p -= passo) r.splice(1, 0, p);
    return r;
  }

  function montar(dadosBytes, v, mascara) {
    const tam = v * 4 + 17;
    const m = Array.from({ length: tam }, () => new Array(tam).fill(false));
    const fn = Array.from({ length: tam }, () => new Array(tam).fill(false));
    const set = (x, y, c) => { m[y][x] = c; fn[y][x] = true; };
    for (let i = 0; i < tam; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    const localizador = (x, y) => { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)), xx = x + dx, yy = y + dy; if (xx >= 0 && xx < tam && yy >= 0 && yy < tam) set(xx, yy, d !== 2 && d !== 4); } };
    localizador(3, 3); localizador(tam - 4, 3); localizador(3, tam - 4);
    const pos = posicoesAlinhamento(v);
    pos.forEach((px, i) => pos.forEach((py, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === pos.length - 1) || (i === pos.length - 1 && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(px + dx, py + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }));
    const formato = (masc) => {
      const dados = (0 << 3) | masc; let rem = dados; // nível M = 0
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const bits = ((dados << 10) | rem) ^ 0x5412;
      for (let i = 0; i <= 5; i++) set(8, i, bit(bits, i));
      set(8, 7, bit(bits, 6)); set(8, 8, bit(bits, 7)); set(7, 8, bit(bits, 8));
      for (let i = 9; i < 15; i++) set(14 - i, 8, bit(bits, i));
      for (let i = 0; i < 8; i++) set(tam - 1 - i, 8, bit(bits, i));
      for (let i = 8; i < 15; i++) set(8, tam - 15 + i, bit(bits, i));
      set(8, tam - 8, true);
    };
    formato(0);
    if (v >= 7) {
      let rem = v; for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
      const bits = (v << 12) | rem;
      for (let i = 0; i < 18; i++) { const c = bit(bits, i), a = tam - 11 + (i % 3), b = Math.floor(i / 3); set(a, b, c); set(b, a, c); }
    }
    // dados em zigue-zague
    let k = 0;
    for (let direita = tam - 1; direita >= 1; direita -= 2) {
      if (direita === 6) direita = 5;
      for (let vert = 0; vert < tam; vert++) for (let j = 0; j < 2; j++) {
        const x = direita - j, sobe = ((direita + 1) & 2) === 0, y = sobe ? tam - 1 - vert : vert;
        if (!fn[y][x] && k < dadosBytes.length * 8) { m[y][x] = bit(dadosBytes[k >>> 3], 7 - (k & 7)); k++; }
      }
    }
    if (mascara >= 0) {
      for (let y = 0; y < tam; y++) for (let x = 0; x < tam; x++) {
        if (fn[y][x]) continue;
        const inv = [(x + y) % 2 === 0, y % 2 === 0, x % 3 === 0, (x + y) % 3 === 0, (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x * y) % 2 + (x * y) % 3 === 0, ((x * y) % 2 + (x * y) % 3) % 2 === 0, ((x + y) % 2 + (x * y) % 3) % 2 === 0][mascara];
        if (inv) m[y][x] = !m[y][x];
      }
      formato(mascara);
    }
    return m;
  }

  function penalidade(m) {
    const tam = m.length; let p = 0;
    const linhas = [];
    for (let y = 0; y < tam; y++) linhas.push(m[y].map(Number));
    for (let x = 0; x < tam; x++) linhas.push(m.map((l) => Number(l[x])));
    for (const l of linhas) {
      let corrida = 1;
      for (let i = 1; i <= tam; i++) {
        if (i < tam && l[i] === l[i - 1]) corrida++;
        else { if (corrida >= 5) p += 3 + (corrida - 5); corrida = 1; }
      }
      const s = l.join('');
      p += 40 * ((s.match(/(?=00001011101)/g) || []).length + (s.match(/(?=10111010000)/g) || []).length);
    }
    for (let y = 0; y < tam - 1; y++) for (let x = 0; x < tam - 1; x++) { const c = m[y][x]; if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) p += 3; }
    let escuros = 0; for (const l of m) for (const c of l) if (c) escuros++;
    p += Math.floor(Math.abs(escuros * 20 - tam * tam * 10) / (tam * tam)) * 10;
    return p;
  }

  function codificar(texto) {
    const bytes = Array.from(new TextEncoder().encode(texto));
    let v = 1;
    for (; ; v++) {
      if (v > 40) throw new Error('Texto grande demais para o QR Code');
      if (4 + (v < 10 ? 8 : 16) + bytes.length * 8 <= palavrasDeDados(v) * 8) break;
    }
    const bits = [];
    const poe = (valor, n) => { for (let i = n - 1; i >= 0; i--) bits.push((valor >>> i) & 1); };
    poe(0b0100, 4); poe(bytes.length, v < 10 ? 8 : 16); bytes.forEach((b) => poe(b, 8));
    const capacidade = palavrasDeDados(v) * 8;
    poe(0, Math.min(4, capacidade - bits.length));
    poe(0, (8 - (bits.length % 8)) % 8);
    for (let pad = 0xEC; bits.length < capacidade; pad ^= 0xEC ^ 0x11) poe(pad, 8);
    const palavras = []; for (let i = 0; i < bits.length; i += 8) palavras.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    const total = comEcc(palavras, v);
    let melhor = null, menor = Infinity;
    for (let mascara = 0; mascara < 8; mascara++) { const m = montar(total, v, mascara), p = penalidade(m); if (p < menor) { menor = p; melhor = m; } }
    return melhor;
  }

  function svg(texto, rotulo) {
    const m = codificar(texto), tam = m.length, borda = 4, total = tam + borda * 2;
    const NS = 'http://www.w3.org/2000/svg';
    const el = document.createElementNS(NS, 'svg');
    el.setAttribute('viewBox', `0 0 ${total} ${total}`);
    el.setAttribute('role', 'img'); el.setAttribute('aria-label', rotulo || 'QR Code');
    el.setAttribute('shape-rendering', 'crispEdges'); el.setAttribute('class', 'qr-svg');
    const fundo = document.createElementNS(NS, 'rect');
    fundo.setAttribute('width', String(total)); fundo.setAttribute('height', String(total)); fundo.setAttribute('fill', '#ffffff');
    let d = '';
    for (let y = 0; y < tam; y++) for (let x = 0; x < tam; x++) if (m[y][x]) d += `M${x + borda} ${y + borda}h1v1h-1z`;
    const caminho = document.createElementNS(NS, 'path'); caminho.setAttribute('d', d); caminho.setAttribute('fill', '#000000');
    el.append(fundo, caminho);
    return el;
  }

  window.QR = { svg, codificar };
})();
