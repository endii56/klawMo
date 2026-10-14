import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CONFIG_PATH = path.join(ROOT, 'config.json');

export function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    console.error('No se encontro config.json.');
    console.error('Copia config.example.json a config.json y edita tus rutas.');
    process.exit(1);
  }

  let config;
  try {
    config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (err) {
    console.error(`config.json no es JSON valido: ${err.message}`);
    process.exit(1);
  }

  if (!Array.isArray(config.sources) || config.sources.length === 0) {
    console.error('config.json necesita "sources": un array no vacio de { label, path }.');
    process.exit(1);
  }
  for (const source of config.sources) {
    if (!source.label || !source.path) {
      console.error('Cada entrada de "sources" necesita "label" y "path".');
      process.exit(1);
    }
  }
  if (typeof config.port !== 'number') {
    console.error('config.json necesita "port" (numero).');
    process.exit(1);
  }
  if (typeof config.activeThresholdSeconds !== 'number') {
    console.error('config.json necesita "activeThresholdSeconds" (numero).');
    process.exit(1);
  }
  if (typeof config.prices !== 'object' || config.prices === null) {
    console.error('config.json necesita "prices" (objeto por modelo).');
    process.exit(1);
  }
  if (config.repos !== undefined) {
    if (!Array.isArray(config.repos)) {
      console.error('"repos", si se define, debe ser un array de { label, path }.');
      process.exit(1);
    }
    for (const repo of config.repos) {
      if (!repo.label || !repo.path) {
        console.error('Cada entrada de "repos" necesita "label" y "path".');
        process.exit(1);
      }
    }
  } else {
    config.repos = [];
  }

  return config;
}
