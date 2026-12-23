// Uso: npm run backup            -> cria backups/<data-hora>
//      npm run backup -- restaurar backups/<data-hora>
import path from 'node:path';
import { backup, restore } from '../backup.js';
import { loadConfig } from '../config.js';

const config = loadConfig();
const [command, source] = process.argv.slice(2);
if (config.databaseUrl) {
  console.error('Com PostgreSQL, use pg_dump para o banco e copie a pasta DATA_DIR/files.');
  process.exit(1);
}
if (command === 'restaurar') {
  if (!source) throw new Error('Informe a pasta do backup.');
  await restore(path.resolve(source), config.dataDir);
  console.log(`Restaurado em ${config.dataDir}`);
} else {
  console.log(`Backup criado em ${await backup(config.dataDir, path.resolve('backups'))}`);
}
