// Carrega o arquivo .env (sem precisar instalar pacotes)
const path = require('node:path');
const fs = require('node:fs');
const arquivo = path.join(__dirname, '..', '.env');
if (fs.existsSync(arquivo)) process.loadEnvFile(arquivo);
process.env.TZ = process.env.TZ || 'America/Sao_Paulo';
