const axios = require('axios');

// ============================================================================
//  Compara, piscina por piscina, el ciclo local mas reciente con la corrida mas
//  reciente de Acosux. Por defecto es solo lectura: no modifica nada.
//
//  - Piscinas: se emparejan por nombre (local `name` vs Acosux `corPiscina`).
//  - Ciclo mas reciente: el de inicio mas reciente.
//      local : prep_start_date (o date_begin si no tiene preparacion)
//      Acosux: corFechaDesde (la corrida nueva puede no tener siembra todavia)
//  - Equivalencias: corFechaDesde = prep_start_date, corFechaSiembra = date_begin.
//    Si el nombre coincide y la siembra no, y la corrida tiene corFechaSiembraMadre,
//    date_begin se compara contra esa fecha.
//  - Una corrida con corFechaDesde y sin corFechaSiembra es una plantilla: la piscina
//    ya se cosecho y esta en preparacion (equivale a la plantilla intercycle local).
//    Se compara en la fila "Estado" y, si el ciclo local sigue en produccion, se avisa.
//  - Se comparan: nombre (deben llamarse igual), siembra (date_begin vs
//    corFechaSiembra), inicio de preparacion (prep_start_date vs corFechaDesde)
//    y fin (date_end vs corFechaHasta; 0 / null = sigue abierto). Solo alertan el
//    nombre, la siembra y el fin: si solo difiere el inicio de preparacion la piscina
//    cuenta como coincidente (en una alerta esa fila se marca con "~").
//  - Las fechas se comparan por dia: las locales guardadas a las 00:00 UTC como ese
//    dia UTC (asi estan casi todas) y el resto en hora de Ecuador.
//
//  - Activacion (--activate): si el ciclo local es una plantilla intercycle y la
//    corrida de Acosux ya tiene corFechaSiembra, el ciclo esta sembrado y falta
//    iniciarlo localmente con POST /feeding_cycle/activate. Se pide confirmacion por
//    consola para cada uno. Datos que se envian:
//      date_begin       <- corFechaSiembra (00:00 UTC de ese dia, como el resto)
//      init_weight      <- { value: corPellet, unit: "g" }
//      init_population  <- { value: corNumeroLarvas, unit: "animales" }
//      laboratory       <- corLaboratorio, emparejado con un FarmLab activo
//      season           <- por el mes de siembra (dic-may "winter", jun-nov "summer")
//      nursery "Texcumar", specie "litopenaeus_vannamei", name <- corNumero
//    Si falta un dato o el laboratorio no existe localmente, se omite y se informa.
//
//  Uso: node scripts/compare_acosux_cycles.js [--all] [--activate]
//    --all       muestra tambien las piscinas que coinciden en todo
//    --activate  ofrece activar (con confirmacion) los ciclos sembrados en Acosux
// ============================================================================

//const api_url = "http://18.224.49.5:3001/"
const api_url = "https://biodynamics.tech/"

const LOCAL_POOLS_URL = api_url + 'api/pool/by_organization/?grouped_by_farm=false';
const LOCAL_CYCLES_URL = api_url + 'api/feeding_cycle/by_pool';
const ACTIVATE_URL = api_url + 'api/feeding_cycle/activate';
const FARM_LABS_URL = api_url + 'api/farm-lab/by_organization';
const ACOSUX_RUNS_URL = 'https://ms.acosux.com/MSPrdShrimp/produccionArchivoController/getListaCorridas/LUK/LKM/';
const LOGIN_URL = api_url + 'api/auth/login';
const ACOSUX_TOKEN_URL = 'https://ms.acosux.com/MSPrdShrimp/token';

// Las credenciales (usuario y clave) NUNCA se guardan: se piden por consola solo cuando
// hace falta un token nuevo (la clave se escribe oculta). Los tokens si se guardan en
// .tokens.env (ignorado por git) y se reutilizan hasta que estan por vencer.
//  - Lukmar: POST /api/auth/login -> { token }; el JWT dura 7 dias.
//  - Acosux: GET /token/<usuario>/<clave>/<dias> -> "Bearer <jwt>"; dura los <dias> pedidos.
// Para forzar tokens nuevos (y que vuelva a pedir credenciales), borrar .tokens.env.
const ACOSUX_TOKEN_DAYS = 30;
const TOKENS_FILE = require('path').join(__dirname, '.tokens.env');
const TOKEN_MARGIN_SECS = 5 * 60;

// Lee los tokens guardados (LUKMAR_TOKEN / ACOSUX_TOKEN) de .tokens.env.
function loadSavedTokens() {
    const tokens = {};
    try {
        for (const line of require('fs').readFileSync(TOKENS_FILE, 'utf8').split(/\r?\n/)) {
            const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
            if (m) tokens[m[1]] = m[2];
        }
    } catch (_) { /* aun no existe */ }
    return tokens;
}

// Escribe/actualiza KEY=valor en .tokens.env conservando el resto de lineas.
function saveToken(key, value) {
    const fs = require('fs');
    let text = '';
    try { text = fs.readFileSync(TOKENS_FILE, 'utf8'); } catch (_) { /* se crea */ }
    const re = new RegExp(`^\s*${key}\s*=.*$`, 'm');
    if (re.test(text)) text = text.replace(re, () => `${key}=${value}`);
    else text += (text && !text.endsWith('\n') ? '\n' : '') + `${key}=${value}\n`;
    fs.writeFileSync(TOKENS_FILE, text);
}

// Segundos unix de vencimiento de un JWT; 0 si no se puede leer.
function jwtExp(token) {
    try {
        return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString()).exp || 0;
    } catch (_) { return 0; }
}

function isTokenValid(token) {
    return !!token && jwtExp(token) - Math.floor(Date.now() / 1000) > TOKEN_MARGIN_SECS;
}

// Token guardado si sigue vigente; si no, pide credenciales por consola, obtiene uno nuevo y lo guarda.
async function getToken(envKey, label, fetchFn) {
    const saved = loadSavedTokens()[envKey];
    if (isTokenValid(saved)) {
        const days = ((jwtExp(saved) - Date.now() / 1000) / 86400).toFixed(1);
        console.log(`Token de ${label}: reutilizado (vence en ${days} dias).`);
        return saved;
    }
    console.log(`Token de ${label}: no hay uno vigente, ingresa las credenciales (no se guardan).`);
    const fresh = await fetchFn(await askCredentials(label));
    saveToken(envKey, fresh);
    console.log(`Token de ${label}: nuevo, guardado en .tokens.env.`);
    return fresh;
}

// Pregunta por consola. Con hidden=true no muestra lo que se escribe (para claves).
function ask(question, hidden = false) {
    const readline = require('readline');
    if (!process.stdin.isTTY) {
        throw new Error('Se necesita una consola interactiva para pedir las credenciales.');
    }
    return new Promise((resolve) => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
        if (hidden) {
            rl._writeToOutput = (str) => { if (str.includes(question)) rl.output.write(str); };
        }
        rl.question(question, (answer) => {
            rl.close();
            if (hidden) process.stdout.write('\n');
            resolve(answer.trim());
        });
    });
}

async function askCredentials(label) {
    const user = await ask(`Usuario de ${label}: `);
    const password = await ask(`Clave de ${label}: `, true);
    if (!user || !password) throw new Error(`Faltan usuario o clave de ${label}`);
    return { user, password };
}

async function fetchLukmarToken({ user, password }) {
    const res = await axios.post(LOGIN_URL, { username: user, password });
    if (!res.data || !res.data.token) throw new Error('Login de Lukmar sin token en la respuesta');
    return res.data.token;
}

async function fetchAcosuxToken({ user, password }) {
    const url = `${ACOSUX_TOKEN_URL}/${encodeURIComponent(user)}/${encodeURIComponent(password)}/${ACOSUX_TOKEN_DAYS}`;
    const res = await axios.get(url, { responseType: 'text', transformResponse: (d) => d });
    const token = String(res.data).trim().replace(/^Bearer\s+/i, '');
    if (!token) throw new Error('Acosux no devolvio token');
    return token;
}

const SHOW_ALL = process.argv.includes('--all');
const ACTIVATE_MODE = process.argv.includes('--activate');
const TZ_OFFSET_SECS = 5 * 3600; // Ecuador UTC-05:00

// Normaliza nombres de piscina y de ciclo (ej. " k08 " -> "K08")
function normalizeName(text) {
    if (!text) return '';
    return String(text).trim().toUpperCase();
}

// Dia en hora de Ecuador (YYYY-MM-DD) de un unix en segundos; null si no hay fecha.
function dayFromUnix(secs) {
    if (!secs || secs <= 0) return null;
    return new Date((secs - TZ_OFFSET_SECS) * 1000).toISOString().slice(0, 10);
}

// Dia de una fecha de ciclo local. Casi todas se guardan a las 00:00 UTC del dia que
// representan (p. ej. 2026-09-24T00:00Z = siembra del 24/09, igual que en Acosux): esas
// se leen como dia UTC. Cualquier otra hora (p. ej. 05:00 UTC = 00:00 en Ecuador) se
// lee en hora de Ecuador.
function dayFromCycleDate(secs) {
    if (!secs || secs <= 0) return null;
    if (secs % 86400 === 0) return new Date(secs * 1000).toISOString().slice(0, 10);
    return dayFromUnix(secs);
}

// Dia en hora de Ecuador de una fecha ISO de Acosux ("2026-10-27T05:00:00.000+00:00").
function dayFromIso(iso) {
    if (!iso) return null;
    const ms = new Date(iso).getTime();
    return Number.isNaN(ms) ? null : dayFromUnix(Math.floor(ms / 1000));
}

// Tipo de piscina de biodynamics (pool.type): POND = engorde, PRE_POND = precria.
function typeLabel(type) {
    if (type === 'POND') return 'Engorde';
    if (type === 'PRE_POND') return 'Precria';
    return type ? String(type) : 'Sin tipo';
}

// Estado de un ciclo local: en produccion, cosechado o plantilla en preparacion.
function localState(c) {
    if (c.cycle_status === 'intercycle') return 'plantilla (preparacion)';
    if (c.cycle_status === 'production') return 'en produccion';
    return 'cosechado';
}

// Estado de una corrida de Acosux. Con corFechaDesde pero sin corFechaSiembra es una
// plantilla: la piscina ya se cosecho y esta en preparacion del ciclo siguiente.
function acosuxState(r) {
    if (r.corFechaDesde && !r.corFechaSiembra) return 'plantilla (preparacion)';
    return r.corFechaHasta ? 'cosechado' : 'en produccion';
}

// Fecha de Acosux -> 00:00 UTC de su dia en Ecuador (convencion de las fechas de ciclo locales).
function cycleDateFromIso(iso) {
    const day = dayFromIso(iso);
    return day ? Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 1000 : null;
}

// Temporada por el mes de siembra (Ecuador): diciembre a mayo invierno, junio a noviembre verano.
function seasonForDay(day) {
    const month = +day.slice(5, 7);
    return (month === 12 || month <= 5) ? 'winter' : 'summer';
}

// Normaliza un nombre de laboratorio para emparejarlo (espacios y mayusculas).
const normalizeLab = (name) => String(name || '').trim().replace(/\s+/g, ' ').toUpperCase();

// Laboratorio local (FarmLab activo, con el nombre exacto que valida /activate) para el
// de Acosux. Si viene compuesto ("CHOMARLAB/LA CHAMECITA"), prueba cada parte en orden.
function matchLaboratory(acosuxLab, activeLabNames) {
    const candidates = [acosuxLab, ...String(acosuxLab || '').split('/')];
    for (const candidate of candidates) {
        const found = activeLabNames.find((n) => normalizeLab(n) === normalizeLab(candidate));
        if (found) return found;
    }
    return null;
}

// Pregunta por consola y devuelve true solo con "s" / "si".
function askYesNo(question) {
    const readline = require('readline');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    return new Promise((resolve) => rl.question(question, (answer) => {
        rl.close();
        resolve(/^(s|si|sí)$/i.test(String(answer).trim()));
    }));
}

function asArray(data) {
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.data)) return data.data;
    return [];
}

// Ciclo local mas reciente por inicio: prep_start_date (equivale a corFechaDesde), o
// date_begin (equivale a corFechaSiembra) si el ciclo no tiene preparacion.
function latestLocalCycle(cycles) {
    const startOf = (c) => (c.prep_start_date > 0 ? c.prep_start_date : (c.date_begin > 0 ? c.date_begin : 0));
    return cycles
        .filter((c) => startOf(c) > 0)
        .sort((a, b) => startOf(b) - startOf(a))[0] || null;
}

// Corrida de Acosux mas reciente por corFechaDesde.
function latestAcosuxRun(runs) {
    const startOf = (r) => new Date(r.corFechaDesde || r.corFechaSiembra || 0).getTime() || 0;
    return runs.filter((r) => startOf(r) > 0).sort((a, b) => startOf(b) - startOf(a))[0] || null;
}

async function run() {
    try {
        // En serie: si hacen falta credenciales de ambos, los prompts no se mezclan.
        const LUKMAR_TOKEN = await getToken('LUKMAR_TOKEN', 'Lukmar', fetchLukmarToken);
        const ACOSUX_TOKEN = await getToken('ACOSUX_TOKEN', 'Acosux', fetchAcosuxToken);
        const authHeaders = { headers: { Authorization: `Bearer ${LUKMAR_TOKEN}` } };
        if (ACTIVATE_MODE) {
            console.log("🔧 MODO ACTIVACION: se pedira confirmacion para cada ciclo a iniciar.\n");
        } else {
            console.log("👀 Solo lectura: no se modifica nada. Para activar ciclos usa --activate.\n");
        }

        // 1. Piscinas locales
        console.log('Obteniendo piscinas locales...');
        const localPools = asArray((await axios.get(LOCAL_POOLS_URL, authHeaders)).data);
        console.log(`Se obtuvieron ${localPools.length} piscinas locales.`);

        // 2. Corridas de Acosux, agrupadas por piscina
        console.log('Obteniendo corridas de Acosux...');
        const acosuxRuns = asArray((await axios.get(ACOSUX_RUNS_URL, {
            headers: { Authorization: `Bearer ${ACOSUX_TOKEN}` }
        })).data);
        console.log(`Se obtuvieron ${acosuxRuns.length} corridas de Acosux.\n`);

        const runsByPool = new Map();
        for (const r of acosuxRuns) {
            const poolName = normalizeName(r.prdCorridaPK && r.prdCorridaPK.corPiscina);
            if (!poolName) continue;
            if (!runsByPool.has(poolName)) runsByPool.set(poolName, []);
            runsByPool.get(poolName).push(r);
        }

        // Resumen por tipo de piscina (pool.type): engorde, precria u otros.
        const statsByType = {};
        const statsFor = (pool) => {
            const key = typeLabel(pool.type);
            if (!statsByType[key]) {
                statsByType[key] = {
                    ok: 0, prepOnly: 0, viaMadre: 0, withDiffs: 0,
                    cosechadaEnAcosux: [], localOnly: [], noLocalCycle: [], noAcosuxRun: [],
                };
            }
            return statsByType[key];
        };
        const seenAcosuxPools = new Set();
        // Plantillas locales que en Acosux ya estan sembradas: candidatas a /activate.
        const toActivate = [];

        const sortedPools = [...localPools].sort((a, b) => normalizeName(a.name).localeCompare(normalizeName(b.name)));
        for (const pool of sortedPools) {
            const poolName = normalizeName(pool.name);
            if (!poolName) continue;
            const st = statsFor(pool);

            const runs = runsByPool.get(poolName);
            if (!runs) {
                st.localOnly.push(pool.name);
                continue;
            }
            seenAcosuxPools.add(poolName);

            // 3. Ciclos locales de la piscina
            let cycles = [];
            try {
                cycles = asArray((await axios.get(`${LOCAL_CYCLES_URL}?id_pool=${pool.id}`, authHeaders)).data);
            } catch (err) {
                console.error(`  ❌ [${pool.name}] error obteniendo ciclos: ${err.response?.status || err.message}`);
                continue;
            }

            const local = latestLocalCycle(cycles);
            const acosux = latestAcosuxRun(runs);
            if (!local) { st.noLocalCycle.push(pool.name); continue; }
            if (!acosux) { st.noAcosuxRun.push(pool.name); continue; }

            const acosuxName = acosux.prdCorridaPK.corNumero;
            const rows = [
                {
                    label: 'Nombre',
                    local: local.name || '(sin nombre)',
                    acosux: acosuxName,
                    same: normalizeName(local.name) === normalizeName(acosuxName),
                },
                {
                    label: 'Estado',
                    local: localState(local),
                    acosux: acosuxState(acosux),
                },
                {
                    label: 'Siembra',
                    local: dayFromCycleDate(local.date_begin) || '-',
                    acosux: dayFromIso(acosux.corFechaSiembra) || '-',
                },
                {
                    label: 'Inicio prep.',
                    alert: false, // informativo: una diferencia solo aqui no genera alerta
                    local: dayFromCycleDate(local.prep_start_date) || '-',
                    acosux: dayFromIso(acosux.corFechaDesde) || '-',
                },
                {
                    label: 'Fin',
                    local: dayFromCycleDate(local.date_end) || 'abierto',
                    acosux: dayFromIso(acosux.corFechaHasta) || 'abierto',
                },
            ];
            for (const row of rows) {
                if (row.same === undefined) row.same = row.local === row.acosux;
            }

            // Con el nombre correcto y la siembra distinta, si la corrida tiene
            // corFechaSiembraMadre se compara date_begin contra esa fecha.
            const nameRow = rows.find((r) => r.label === 'Nombre');
            const siembraRow = rows.find((r) => r.label === 'Siembra');
            if (nameRow.same && !siembraRow.same && acosux.corFechaSiembraMadre) {
                const madre = dayFromIso(acosux.corFechaSiembraMadre);
                siembraRow.acosux = `${siembraRow.acosux} (madre: ${madre || '-'})`;
                siembraRow.same = siembraRow.local === madre;
                if (siembraRow.same) siembraRow.viaMadre = true;
            }

            // Plantilla intercycle local con la corrida ya sembrada en Acosux: falta iniciarla.
            if (local.cycle_status === 'intercycle' && acosux.corFechaSiembra) {
                toActivate.push({ pool, local, acosux });
            }

            // Solo alertan nombre, siembra y fin; el inicio de preparacion es informativo.
            const diffs = rows.filter((r) => !r.same && r.alert !== false);
            if (diffs.length === 0) {
                st.ok++;
                if (siembraRow.viaMadre) st.viaMadre++;
                const prepDiff = rows.some((r) => !r.same);
                if (prepDiff) st.prepOnly++;
                if (SHOW_ALL) console.log(`✅ [${pool.name}] (${typeLabel(pool.type)}) ${local.name} (${local.cycle_status})${siembraRow.viaMadre ? '  (siembra = corFechaSiembraMadre)' : ''}${prepDiff ? '  (solo difiere el inicio de preparacion)' : ''}`);
                continue;
            }

            st.withDiffs++;
            console.log(`⚠️  [${pool.name}] (${typeLabel(pool.type)}) local ${local.name || '(sin nombre)'} (${local.cycle_status}) <-> Acosux ${acosuxName}${acosux.corActiva ? ' (activa)' : ''}`);
            for (const r of rows) {
                const mark = r.same ? '  ' : (r.alert === false ? ' ~' : '->');
                console.log(`   ${mark} ${r.label.padEnd(13)} local: ${String(r.local).padEnd(24)} acosux: ${r.acosux}`);
            }
            // Acosux ya tiene la plantilla del ciclo siguiente (piscina cosechada) pero el
            // ciclo local sigue en produccion: falta cerrarlo localmente.
            if (acosuxState(acosux) === 'plantilla (preparacion)' && local.cycle_status === 'production') {
                st.cosechadaEnAcosux.push(pool.name);
                console.log(`   ⛔ En Acosux la piscina ya se cosecho (plantilla ${acosuxName}); el ciclo local ${local.name} sigue en produccion.`);
            }
        }

        const acosuxOnly = [...runsByPool.keys()].filter((name) => !seenAcosuxPools.has(name)).sort();

        // Columnas: Engorde, Precria, otros tipos que aparezcan, y Total.
        const typeOrder = ['Engorde', 'Precria'];
        const types = [
            ...typeOrder.filter((t) => statsByType[t]),
            ...Object.keys(statsByType).filter((t) => !typeOrder.includes(t)).sort(),
        ];
        const sum = (fn) => types.reduce((acc, t) => acc + fn(statsByType[t]), 0);
        const metrics = [
            ['Coinciden', (s) => s.ok],
            ['  solo difiere inicio prep.', (s) => s.prepOnly],
            ['  siembra coincide con la madre', (s) => s.viaMadre],
            ['Con diferencias', (s) => s.withDiffs],
            ['  cosechadas en Acosux, local en prod.', (s) => s.cosechadaEnAcosux.length],
            ['Solo locales (sin Acosux)', (s) => s.localOnly.length],
            ['Sin ciclo local con fecha', (s) => s.noLocalCycle.length],
            ['Sin corrida Acosux con fecha', (s) => s.noAcosuxRun.length],
        ];

        const LABEL_W = 40;
        // Cada columna mide lo que su nombre + 2 espacios (minimo 10).
        const colW = (t) => Math.max(10, t.length + 2);
        const header = ''.padEnd(LABEL_W) + [...types, 'Total'].map((t) => t.padStart(colW(t))).join('');
        console.log(`\n========== RESUMEN ==========`);
        console.log(header);
        for (const [label, fn] of metrics) {
            const cells = types.map((t) => String(fn(statsByType[t])).padStart(colW(t))).join('');
            console.log(`${label.padEnd(LABEL_W)}${cells}${String(sum(fn)).padStart(colW('Total'))}`);
        }
        console.log(`${'Solo en Acosux (sin piscina local)'.padEnd(LABEL_W)}${''.padStart(types.reduce((w, t) => w + colW(t), 0))}${String(acosuxOnly.length).padStart(colW('Total'))}`);
        console.log(`=============================`);

        const printList = (title, list) => {
            if (list.length > 0) console.log(`\n${title} (${list.length}): ${list.join(', ')}`);
        };
        for (const t of types) {
            const s = statsByType[t];
            printList(`[${t}] Cosechadas en Acosux con el ciclo local aun en produccion`, s.cosechadaEnAcosux);
            printList(`[${t}] Piscinas locales sin match en Acosux`, s.localOnly);
            printList(`[${t}] Piscinas sin ciclo local con fecha`, s.noLocalCycle);
            printList(`[${t}] Piscinas sin corrida en Acosux con fecha`, s.noAcosuxRun);
        }
        printList('Piscinas de Acosux sin match local', acosuxOnly);
        printList('Plantillas locales ya sembradas en Acosux (activar con --activate)',
            toActivate.map((t) => `${t.pool.name} (${t.acosux.prdCorridaPK.corNumero})`));

        if (ACTIVATE_MODE) {
            await activateCycles(toActivate, authHeaders);
        }
    } catch (error) {
        console.error('Error general:', error.response?.status || '', error.message);
    }
}

// Activa, con confirmacion por consola, las plantillas locales ya sembradas en Acosux.
async function activateCycles(toActivate, authHeaders) {
    console.log(`\n========== ACTIVACION ==========`);
    if (toActivate.length === 0) {
        console.log('No hay plantillas locales sembradas en Acosux.');
        return;
    }
    // Sin consola interactiva no se puede confirmar: se muestra lo que se enviaria y no se activa nada.
    const interactive = !!process.stdin.isTTY;
    if (!interactive) {
        console.log('⛔ No hay una consola interactiva para confirmar: solo se muestra lo que se enviaria.');
    }

    const labs = asArray((await axios.get(FARM_LABS_URL, authHeaders)).data);
    const activeLabNames = labs.filter((l) => l.isActive !== false).map((l) => l.name);

    const summary = { activated: [], declined: [], skipped: [], failed: [] };
    for (const { pool, local, acosux } of toActivate) {
        const acosuxName = acosux.prdCorridaPK.corNumero;
        const day = dayFromIso(acosux.corFechaSiembra);
        const laboratory = matchLaboratory(acosux.corLaboratorio, activeLabNames);
        const payload = {
            id: local.id,
            name: acosuxName,
            date_begin: cycleDateFromIso(acosux.corFechaSiembra),
            init_weight: { value: acosux.corPellet, unit: 'g' },
            init_population: { value: acosux.corNumeroLarvas, unit: 'animales' },
            season: seasonForDay(day),
            laboratory,
            nursery: 'Texcumar',
            specie: 'litopenaeus_vannamei',
        };

        console.log(`\n[${pool.name}] (${typeLabel(pool.type)}) plantilla local ${local.name} -> Acosux ${acosuxName}`);
        console.log(`   siembra:     ${day}  (preparacion local desde ${dayFromCycleDate(local.prep_start_date) || '-'})`);
        console.log(`   peso:        ${acosux.corPellet} g`);
        console.log(`   poblacion:   ${acosux.corNumeroLarvas} animales`);
        console.log(`   laboratorio: ${laboratory || '-'}  (Acosux: "${acosux.corLaboratorio}")`);
        console.log(`   temporada:   ${payload.season}   vivero: Texcumar   especie: litopenaeus_vannamei`);

        // Datos que /activate rechazaria: se omite sin preguntar.
        const problems = [];
        if (!(acosux.corPellet > 0)) problems.push('sin peso (corPellet)');
        if (!(acosux.corNumeroLarvas > 0)) problems.push('sin poblacion (corNumeroLarvas)');
        if (!laboratory) problems.push(`laboratorio "${acosux.corLaboratorio}" no existe como FarmLab activo`);
        if (local.prep_start_date > 0 && payload.date_begin < local.prep_start_date) {
            problems.push('la siembra es anterior a la preparacion local');
        }
        if (problems.length > 0) {
            console.log(`   ⏭️  Omitido: ${problems.join('; ')}`);
            summary.skipped.push(pool.name);
            continue;
        }

        if (!interactive || !(await askYesNo('   ¿Activar este ciclo? [s/N] '))) {
            console.log('   ↩️  No se activa.');
            summary.declined.push(pool.name);
            continue;
        }

        try {
            await axios.post(ACTIVATE_URL, payload, authHeaders);
            console.log('   ✅ Activado.');
            summary.activated.push(pool.name);
        } catch (err) {
            console.error('   ❌ Error:', err.response?.data || err.message);
            summary.failed.push(pool.name);
        }
    }

    console.log(`\nActivados: ${summary.activated.length}  No confirmados: ${summary.declined.length}  Omitidos: ${summary.skipped.length}  Errores: ${summary.failed.length}`);
}

run();
