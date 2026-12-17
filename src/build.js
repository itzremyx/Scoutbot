const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'BUILD');
let cached;

function label() {
  if (cached !== undefined) return cached;
  try {
    cached = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/)[0] || 'unknown';
  } catch {
    cached = 'unknown';
  }
  return cached;
}

module.exports = { label };
