require('dotenv').config();
const express = require('express'), path = require('path'), fs = require('fs'), crypto = require('crypto');
const multer = require('multer'), { Pool } = require('pg'), { createClient } = require('@supabase/supabase-js');
const helmet = require('helmet'), rateLimit = require('express-rate-limit'), jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser'), PDFDocument = require('pdfkit');

const E = process.env, BUCKET = E.BUCKET || 'documentos', PUB = path.join(__dirname, 'public');
for (const k of ['DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'ADMIN_USER', 'ADMIN_PASSWORD', 'JWT_SECRET'])
  if (!E[k]) { console.error('Falta la variable de entorno ' + k); process.exit(1); }

const pool = new Pool({ connectionString: E.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const sb = createClient(E.SUPABASE_URL, E.SUPABASE_SERVICE_KEY);
const app = express();
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: { directives: {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.tailwindcss.com', 'https://cdnjs.cloudflare.com'],
  styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
  fontSrc: ['https://fonts.gstatic.com'],
  imgSrc: ["'self'", 'data:', 'blob:', E.SUPABASE_URL],
  connectSrc: ["'self'"], frameAncestors: ["'none'"]
} } }));
app.use(express.json({ limit: '50kb' }));
app.use(cookieParser());
app.use(express.static(PUB));

/* ---------- Utilidades ---------- */
const eq = (a, b) => crypto.timingSafeEqual(
  crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
const auth = (req, res, next) => {
  try { jwt.verify(req.cookies.t, E.JWT_SECRET); next(); } catch { res.status(401).json({ error: 'No autorizado' }); }
};
// Verifica el contenido real del archivo (no solo lo que dice el navegador)
const kind = b => !b || b.length < 12 ? null
  : b.slice(0, 4).toString() === '%PDF' ? ['pdf', 'application/pdf']
  : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? ['jpg', 'image/jpeg']
  : b.slice(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ? ['png', 'image/png']
  : b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP' ? ['webp', 'image/webp'] : null;
const up = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 3 } });
const money = n => '$' + Number(n).toLocaleString('es-MX', { minimumFractionDigits: 2 }) + ' MXN';

/* ---------- Registro público de jugadores ---------- */
app.post('/api/jugadores', rateLimit({ windowMs: 60 * 60 * 1000, max: 10 }),
  up.fields([{ name: 'foto', maxCount: 1 }, { name: 'acta', maxCount: 1 }, { name: 'curpf', maxCount: 1 }]),
  async (req, res) => {
    try {
      const b = req.body, curp = String(b.curp || '').toUpperCase().trim(), edad = parseInt(b.e, 10);
      if (!/^[A-Z]{4}\d{6}[HM][A-Z]{5}[A-Z0-9]\d$/.test(curp)) return res.status(400).json({ error: 'La CURP no es válida.' });
      if (!b.n || !edad || b.pv !== 'on') return res.status(400).json({ error: 'Faltan datos o aceptar el aviso de privacidad.' });
      if (edad < 18 && !String(b.tutor || '').trim()) return res.status(400).json({ error: 'Indica el nombre del padre, madre o tutor.' });
      const files = {};
      for (const k of ['foto', 'acta', 'curpf']) {
        const f = (req.files[k] || [])[0], t = f && kind(f.buffer);
        if (!t || (k === 'foto' && t[0] === 'pdf')) return res.status(400).json({ error: 'Archivo inválido: ' + k + ' (usa JPG, PNG, WEBP o PDF; la foto no puede ser PDF).' });
        files[k] = { buf: f.buffer, ext: t[0], type: t[1] };
      }
      if ((await pool.query('select 1 from jugadores where curp=$1', [curp])).rowCount)
        return res.status(409).json({ error: 'Esa CURP ya está registrada.' });
      const id = crypto.randomUUID(), paths = {};
      for (const k in files) {
        paths[k] = `${id}/${k}.${files[k].ext}`;
        const { error } = await sb.storage.from(BUCKET).upload(paths[k], files[k].buf, { contentType: files[k].type });
        if (error) throw error;
      }
      await pool.query(
        `insert into jugadores(id,nombre,edad,telefono,correo,posicion,curp,tutor,foto_path,acta_path,curp_path)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id, b.n.trim(), edad, b.t, b.m, b.p, curp, (b.tutor || '').trim() || null, paths.foto, paths.acta, paths.curpf]);
      res.json({ ok: true });
    } catch (e) { console.error(e); res.status(500).json({ error: 'No se pudo guardar el registro.' }); }
  });

/* ---------- Admin: acceso ---------- */
app.post('/api/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 10 }), (req, res) => {
  const { user, pass } = req.body || {};
  if (!user || !pass || !(eq(user, E.ADMIN_USER) & eq(pass, E.ADMIN_PASSWORD))) return res.status(401).json({ error: 'Credenciales incorrectas' });
  res.cookie('t', jwt.sign({ a: 1 }, E.JWT_SECRET, { expiresIn: '8h' }),
    { httpOnly: true, secure: true, sameSite: 'strict', maxAge: 8 * 3600e3 });
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => { res.clearCookie('t'); res.json({ ok: true }); });
app.get('/api/admin/ping', auth, (req, res) => res.json({ ok: true }));

/* ---------- Admin: jugadores (documentos con enlace temporal de 5 min) ---------- */
app.get('/api/admin/jugadores', auth, async (req, res) => {
  const { rows } = await pool.query('select * from jugadores order by creado_at desc');
  const sign = async p => (await sb.storage.from(BUCKET).createSignedUrl(p, 300)).data?.signedUrl;
  for (const j of rows) { j.foto_url = await sign(j.foto_path); j.acta_url = await sign(j.acta_path); j.curp_url = await sign(j.curp_path); }
  res.json(rows);
});

/* ---------- Admin: cargos (total) y pagos (abonos) ---------- */
app.get('/api/admin/cargos', auth, async (req, res) => {
  const { rows } = await pool.query(
    `select c.id, c.jugador_id, j.nombre, c.concepto, c.total,
            coalesce(sum(p.monto),0) pagado, c.total - coalesce(sum(p.monto),0) saldo
     from cargos c join jugadores j on j.id=c.jugador_id left join pagos p on p.cargo_id=c.id
     group by c.id, j.nombre order by c.creado_at desc`);
  res.json(rows);
});
app.post('/api/admin/cargos', auth, async (req, res) => {
  const { jugador_id, concepto, total } = req.body || {};
  if (!jugador_id || !String(concepto || '').trim() || !(Number(total) > 0)) return res.status(400).json({ error: 'Datos incompletos.' });
  const r = await pool.query('insert into cargos(jugador_id,concepto,total) values($1,$2,$3) returning id',
    [jugador_id, String(concepto).trim(), total]);
  res.json({ id: r.rows[0].id });
});
app.post('/api/admin/pagos', auth, async (req, res) => {
  const { cargo_id, monto, metodo, nota, enviar } = req.body || {};
  if (!cargo_id || !(Number(monto) > 0) || !metodo) return res.status(400).json({ error: 'Datos incompletos.' });
  const s = await pool.query(
    `select c.total - coalesce((select sum(monto) from pagos where cargo_id=c.id),0) saldo from cargos c where c.id=$1`, [cargo_id]);
  if (!s.rowCount) return res.status(404).json({ error: 'Cargo no encontrado.' });
  if (Number(monto) > Number(s.rows[0].saldo)) return res.status(400).json({ error: 'El abono supera el saldo pendiente (' + money(s.rows[0].saldo) + ').' });
  const folio = 'WLV-' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + crypto.randomInt(1000, 9999);
  await pool.query('insert into pagos(cargo_id,monto,metodo,folio,nota) values($1,$2,$3,$4,$5)', [cargo_id, monto, metodo, folio, nota || null]);
  let enviado = false;
  if (enviar) try { enviado = await emailRecibo(folio); } catch (e) { console.error('Correo:', e.message); }
  res.json({ folio, enviado });
});

/* ---------- Recibo PDF ---------- */
async function datosRecibo(folio) {
  const { rows } = await pool.query(
    `select p.*, c.concepto, c.total, j.nombre, j.correo,
            (select coalesce(sum(monto),0) from pagos where cargo_id=c.id) pagado
     from pagos p join cargos c on c.id=p.cargo_id join jugadores j on j.id=c.jugador_id where p.folio=$1`, [folio]);
  return rows[0];
}
function pdfRecibo(r) {
  return new Promise(ok => {
    const d = new PDFDocument({ size: 'A5', margin: 30 }), ch = [];
    d.on('data', c => ch.push(c)).on('end', () => ok(Buffer.concat(ch)));
    d.rect(0, 0, 420, 90).fill('#07090a');
    const logo = [path.join(PUB, 'logo-recibo.jpg'), path.join(PUB, 'logo.png')].find(fs.existsSync);
    if (logo) d.image(logo, 24, 8, { height: 76 });
    d.fillColor('#fff').font('Helvetica-Bold').fontSize(17).text('WOLVES FLAG FOOTBALL', 118, 30);
    d.fillColor('#00f0d0').fontSize(10).text('LIGA UADEC  ·  RECIBO DE PAGO', 118, 54);
    d.rect(0, 90, 420, 4).fill('#00f0d0');
    let y = 120;
    const row = (k, v, big) => {
      d.fillColor('#6e6e6e').font('Helvetica-Bold').fontSize(8).text(k.toUpperCase(), 30, y);
      d.fillColor('#141414').font('Helvetica').fontSize(big ? 14 : 11).text(String(v), 140, y - 2, { width: 250 });
      y += big ? 32 : 28;
    };
    row('Folio', r.folio);
    row('Fecha', new Date(r.creado_at).toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric' }));
    row('Recibí de', r.nombre); row('Concepto', r.concepto); row('Método de pago', r.metodo);
    if (r.nota) row('Notas', r.nota);
    d.rect(30, y + 4, 360, 74).fill('#07090a');
    d.fillColor('#00f0d0').font('Helvetica-Bold').fontSize(9).text('MONTO DE ESTE PAGO', 42, y + 14);
    d.fillColor('#fff').fontSize(20).text(money(r.monto), 42, y + 28);
    d.fillColor('#bbb').fontSize(9).font('Helvetica')
      .text(`Total: ${money(r.total)}   ·   Pagado a la fecha: ${money(r.pagado)}   ·   Saldo: ${money(r.total - r.pagado)}`, 42, y + 58);
    d.moveTo(120, 365).lineTo(300, 365).stroke('#777');
    d.fillColor('#6e6e6e').fontSize(9).text('Firma / Sello de recibido', 0, 371, { align: 'center', width: 420 });
    d.rect(0, 388, 420, 22).fill('#00f0d0');
    d.fillColor('#07090a').font('Helvetica-Bold').fontSize(9).text('VELOCIDAD Y PRECISIÓN', 0, 395, { align: 'center', width: 420 });
    d.end();
  });
}
app.get('/api/admin/recibo/:folio', auth, async (req, res) => {
  const r = await datosRecibo(req.params.folio);
  if (!r) return res.status(404).end();
  res.type('pdf').set('Content-Disposition', `inline; filename="Recibo-${r.folio}.pdf"`).send(await pdfRecibo(r));
});

// Correo por API HTTPS (Brevo): el plan gratuito de Render bloquea puertos SMTP
async function emailRecibo(folio) {
  const r = await datosRecibo(folio);
  if (!r || !r.correo || !E.BREVO_API_KEY || !E.MAIL_FROM) return false;
  const pdf = await pdfRecibo(r);
  const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST', headers: { 'api-key': E.BREVO_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({
      sender: { name: 'Wolves Flag Football', email: E.MAIL_FROM }, to: [{ email: r.correo, name: r.nombre }],
      subject: `Recibo de pago ${r.folio} · Wolves Flag Football`,
      htmlContent: `<p>Hola ${r.nombre.replace(/[<>&]/g, '')}, adjuntamos tu recibo por <b>${money(r.monto)}</b> (${r.concepto.replace(/[<>&]/g, '')}).</p><p>¡Gracias por ser parte de la manada!</p>`,
      attachment: [{ name: `Recibo-${r.folio}.pdf`, content: pdf.toString('base64') }]
    })
  });
  return resp.ok;
}

if (!fs.existsSync(path.join(PUB, 'logo.png'))) console.warn('AVISO: falta public/logo.png; los recibos saldrán sin logo.');
app.get('/admin', (req, res) => res.sendFile(path.join(PUB, 'admin.html')));
app.listen(E.PORT || 3000, () => console.log('Wolves en puerto ' + (E.PORT || 3000)));
