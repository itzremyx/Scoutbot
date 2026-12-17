const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'BUILD');
const now = new Date();
const day = now.toISOString().slice(0, 10);
let revision = 1;

try {
  const [prevDay, prevRev] = fs.readFileSync(file, 'utf8').trim().split('.');
  if (prevDay === day) revision = (Number(prevRev) || 0) + 1;
} catch {}

const label = `${day}.${revision}`;
fs.writeFileSync(file, `${label}\n`);
console.log(`Build marker: ${label}`);
