# Wolves Flag Football · backend

Estructura (en la RAÍZ de tu repo de GitHub):
```
server.js  package.json  schema.sql  .gitignore  .env.example
public/index.html  public/admin.html  public/logo.png   <- mueve aquí tu logo.png
```
Esto también corrige el error `ENOENT ... public/index.html`: el servidor sirve la carpeta `public/`.

## 1. Supabase (base de datos + archivos privados)
1. Crea un proyecto en supabase.com.
2. SQL Editor -> pega y ejecuta `schema.sql`.
3. Storage -> New bucket -> nombre `documentos` -> **déjalo PRIVADO** (sin "Public bucket").
4. Project Settings -> Database -> Connection string (Transaction pooler) = `DATABASE_URL`.
5. Project Settings -> API: `SUPABASE_URL` y la clave **service_role** (`SUPABASE_SERVICE_KEY`). Es secreta: solo en Render, nunca en el HTML ni en GitHub.

## 2. Correo de recibos (Brevo)
Cuenta gratuita en brevo.com -> verifica un correo remitente (`MAIL_FROM`) -> crea una API key (`BREVO_API_KEY`).
Se usa API por HTTPS porque, hasta donde sé, el plan gratuito de Render bloquea el correo SMTP.

## 3. Render
- Build Command: `npm install`  ·  Start Command: `npm start`
- Environment: todas las variables de `.env.example`. `JWT_SECRET`: cadena aleatoria larga. `ADMIN_PASSWORD`: larga y única.
- Despliega y entra a `/admin`.

## Seguridad incluida
Contraseña de admin y sesión en cookie httpOnly · límite de intentos de login y de registros · validación del tipo real de archivo (no solo la extensión) · documentos en bucket privado con enlaces de 5 minutos · cabeceras seguras (helmet) · CURP única.
