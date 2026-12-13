import {createHash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';

const file = new URL('../database.rules.json', import.meta.url);
const config = JSON.parse(await readFile(file, 'utf8'));
const {rulesVersions, ...app} = config.rules.oOoInterAct;
const content = JSON.stringify({...config.rules, oOoInterAct: app});
const hash = createHash('sha256').update(content).digest('hex').slice(0, 16);
const versions = Object.keys(rulesVersions).sort();
const latest = versions.at(-1);
const ownerRead = app.capabilities.assessment['.read'];

// Keep earlier markers readable so a teacher with an older tab won't be asked to downgrade.
if (versions.some(key => !/^v\d{4}_[a-f0-9]{16}$/.test(key) ||
    JSON.stringify(rulesVersions[key]) !== JSON.stringify({'.read': ownerRead}))) {
  throw new Error('規則版本標記只能允許房主讀取。');
}
if (!latest?.endsWith('_' + hash)) {
  if (!process.argv.includes('--update')) {
    throw new Error('Firebase 規則已變更。請執行 npm run rules:version 並一併提交 database.rules.json。');
  }
  const next = Number(latest?.slice(1, 5) ?? 0) + 1;
  const key = 'v' + String(next).padStart(4, '0') + '_' + hash;
  rulesVersions[key] = {'.read': ownerRead};
  await writeFile(file, JSON.stringify(config, null, 2) + '\n');
}
