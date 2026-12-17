// Abre backups criptografados (.gsbk) e monta uma pasta pronta para virar a pasta data/ do sistema.
// Uso: node src/restaurar.js PASTA_DE_SAIDA arquivo1.gsbk [arquivo2.gsbk ...]
// Teste (não grava nada, só confere se o backup abre): node src/restaurar.js --testar arquivo.db.gz|arquivo.gsbk [...]
// A senha é pedida na tela (ou vem de BACKUP_SENHA). Os arquivos são abertos do mais antigo para o mais novo:
// o banco e a chave ficam os do backup mais recente, e os comprovantes de todos se somam.
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const pacote = require('./pacote');
const verif = require('./verificar-backup');

async function perguntarSenha() {
  if (process.env.BACKUP_SENHA) return process.env.BACKUP_SENHA;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((ok) => rl.question('Senha do backup (BACKUP_SENHA): ', (r) => { rl.close(); ok(r); }));
}

// Abre cada arquivo e confere o banco, sem gravar nada na pasta data/
async function testar(arquivos) {
  if (!arquivos.length) { console.log('Uso: node src/restaurar.js --testar arquivo.db.gz|arquivo.gsbk [...]'); process.exit(1); }
  let senha = null; let falhou = false;
  for (const arq of arquivos) {
    const nome = path.basename(arq);
    let r;
    if (/\.gz$/i.test(arq)) r = verif.verificarGz(fs.readFileSync(arq));
    else {
      if (senha === null) senha = await perguntarSenha();
      try {
        const itens = pacote.desempacotar(fs.readFileSync(arq), senha);
        const banco = itens.find((it) => it.nome === 'gestor.db');
        const comp = itens.filter((it) => it.nome.startsWith('comprovantes/')).length;
        r = banco ? { ...verif.verificarBanco(banco.dados), comprovantes: comp } : { ok: true, soComprovantes: comp };
      } catch (e) { r = { ok: false, erro: e.message }; }
    }
    if (!r.ok) { falhou = true; console.log(`FALHOU  ${nome}: ${r.erro}`); }
    else if (r.soComprovantes !== undefined) console.log(`OK      ${nome}: abre; só comprovantes (${r.soComprovantes})`);
    else console.log(`OK      ${nome}: banco íntegro, ${r.servicos} grupo(s), ${r.membros} membro(s), ${r.pagamentos} pagamento(s)${r.comprovantes !== undefined ? `, ${r.comprovantes} comprovante(s)` : ''}`);
  }
  process.exit(falhou ? 1 : 0);
}

async function main() {
  if (process.argv[2] === '--testar') return testar(process.argv.slice(3));
  const [saida, ...arquivos] = process.argv.slice(2);
  if (!saida || !arquivos.length) {
    console.log('Uso: node src/restaurar.js PASTA_DE_SAIDA arquivo1.gsbk [arquivo2.gsbk ...]');
    process.exit(1);
  }
  if (fs.existsSync(path.join(saida, 'gestor.db'))) {
    console.error(`A pasta ${saida} já tem um gestor.db. Use uma pasta nova e vazia para não sobrescrever nada.`);
    process.exit(1);
  }
  const senha = await perguntarSenha();
  // Do mais antigo para o mais novo (o nome tem a data: gestor-AAAA-MM-DD-parteXdeY.gsbk)
  const ordem = arquivos.slice().sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
  fs.mkdirSync(path.join(saida, 'comprovantes'), { recursive: true });
  let banco = null; let comprovantes = 0;
  for (const arq of ordem) {
    let itens;
    try { itens = pacote.desempacotar(fs.readFileSync(arq), senha); }
    catch (e) { console.error(`${path.basename(arq)}: ${e.message}`); process.exit(1); }
    for (const it of itens) {
      if (!pacote.caminhoPermitido(it.nome)) { console.warn(`Ignorado (caminho não permitido): ${it.nome}`); continue; }
      fs.writeFileSync(path.join(saida, it.nome), it.dados, { mode: 0o600 });
      if (it.nome === 'gestor.db') banco = path.basename(arq);
      if (it.nome.startsWith('comprovantes/')) comprovantes++;
    }
    console.log(`Aberto: ${path.basename(arq)} (${itens.length} arquivo(s))`);
  }
  console.log(`\nPronto em ${saida}: ${banco ? `banco de ${banco}` : 'NENHUM banco encontrado (inclua uma parte 1)'}, ${comprovantes} comprovante(s).`);
  if (banco) console.log('Próximo passo: pare o sistema, troque a pasta data/ por esta e suba de novo (veja o LEIA-ME).');
}
main();
