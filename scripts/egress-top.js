const fs = require('fs');
const path = require('path');

const file = process.argv[2] || path.join(process.cwd(), 'apps', 'api', 'supabase-egress.log');
const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
const rows = raw.split(/\r?\n/).filter(Boolean).map((line) => {
  try { return JSON.parse(line); } catch { return null; }
}).filter(Boolean);

const aggregate = (key) => {
  const map = new Map();
  for (const row of rows) {
    const name = row[key] || '(unknown)';
    const item = map.get(name) || {
      name, count: 0, ok: 0, errors: 0, bytes: 0, maxBytes: 0,
      rows: 0, ms: 0, maxMs: 0,
    };
    item.count += 1;
    item.ok += row.ok === false ? 0 : 1;
    item.errors += row.ok === false ? 1 : 0;
    item.bytes += Number(row.bytes) || 0;
    item.maxBytes = Math.max(item.maxBytes, Number(row.bytes) || 0);
    item.rows += Number(row.rows) || 0;
    item.ms += Number(row.ms) || 0;
    item.maxMs = Math.max(item.maxMs, Number(row.ms) || 0);
    map.set(name, item);
  }
  return [...map.values()].sort((a, b) => b.bytes - a.bytes);
};

const fmt = (n) => `${(Number(n) / 1024 / 1024).toFixed(2)} MB`;
const pct = (n, d) => d > 0 ? `${Math.round((n / d) * 100)}%` : '-';
const print = (title, list) => {
  console.log(`\n${title}`);
  for (const row of list.slice(0, 10)) {
    console.log(
      `${row.name} | istek=${row.count} | başarı=${pct(row.ok, row.count)} | ` +
      `hata=${row.errors} | satır=${row.rows} | ${fmt(row.bytes)} | ` +
      `maks=${fmt(row.maxBytes)} | ort=${Math.round(row.ms / row.count)}ms | maks=${row.maxMs}ms`,
    );
  }
};

const totalBytes = rows.reduce((sum, row) => sum + (Number(row.bytes) || 0), 0);
const totalMs = rows.reduce((sum, row) => sum + (Number(row.ms) || 0), 0);
const errors = rows.filter((row) => row.ok === false).length;
const scopes = aggregate('scope');
const tenantRows = aggregate('tenant').filter((row) => row.name !== '(unknown)' && row.name !== '');
const jobRows = aggregate('job').filter((row) => row.name !== '(unknown)' && row.name !== '');

console.log(`Dosya: ${file}`);
console.log(`Kayıt: ${rows.length}`);
console.log(`Toplam veri: ${fmt(totalBytes)} | istek: ${rows.length} | hata: ${errors} | başarı: ${pct(rows.length - errors, rows.length)} | ort: ${rows.length ? Math.round(totalMs / rows.length) : 0}ms`);

for (const scope of scopes) {
  console.log(`Kapsam ${scope.name}: istek=${scope.count} | veri=${fmt(scope.bytes)} | hata=${scope.errors}`);
}

print('EN YÜKSEK ENDPOINTLER (byte)', aggregate('endpoint'));
print('EN YÜKSEK TABLOLAR (byte)', aggregate('table'));
print('EN ÇOK SORGULANAN TABLOLAR', [...aggregate('table')].sort((a, b) => b.count - a.count));
if (tenantRows.length) print('TENANT BAZINDA (byte)', tenantRows);
if (jobRows.length) print('BACKGROUND JOB (byte)', jobRows);
print('EN ÇOK HATA VEREN TABLOLAR', [...aggregate('table')].sort((a, b) => b.errors - a.errors || b.count - a.count));
