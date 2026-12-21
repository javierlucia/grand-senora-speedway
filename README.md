# Grand Señora Speedway

Web del circuito: landing pública (tiempos por vuelta, coches libres, eventos, tickets) y panel del equipo (fichaje, coches averiados, registro de tiempos, inventario, tickets, eventos, administración y registros). Login con Discord.

**Stack:** un único Cloudflare Worker (Hono) + D1 (SQLite) + assets estáticos en `public/`. Sin build.

- Producción: https://grand-senora-speedway.grand-senora-speedway.workers.dev
- Roles (Discord → web): En prácticas < Empleado < Experimentado < Encargado < Jefe. Cualquiera de los 5 ficha, toca inventario, marca coches averiados y registra tiempos. Encargado+ gestiona coches, inventario (catálogo), eventos, ve los registros, cierra turnos y ajusta/reinicia horas. Jefe además cambia roles y configura los canales de Discord.

## Desarrollo local
```
npm install
npm run db:local        # crea las tablas en la D1 local
npm run dev             # http://localhost:8787
```
`.dev.vars` (no se sube) lleva `DISCORD_CLIENT_SECRET`, `SESSION_SECRET` y `DEV_MODE=true`. Con `DEV_MODE` salen botones de login falso por rol (`/auth/dev?role=jefe`), solo en `localhost`.

## Desplegar
```
npm run db:remote       # si hay migraciones nuevas
npm run deploy
```
Secretos en producción (nunca en el repo): `npx wrangler secret put NOMBRE` para `DISCORD_CLIENT_SECRET`, `SESSION_SECRET` y `DISCORD_BOT_TOKEN`.
Los IDs de Discord (no secretos) están en `wrangler.jsonc` → `vars`.

## Discord
1. Portal de desarrolladores → OAuth2 → Redirects: `https://<dominio>/auth/callback` (y `http://localhost:8787/auth/callback` para pruebas).
2. Bot (para logs y para refrescar roles cada 5 min): Bot → Reset Token → `wrangler secret put DISCORD_BOT_TOKEN`; activar **Server Members Intent**; invitarlo al servidor con permisos Gestionar canales + Ver canales + Enviar mensajes.
3. Entrar como Jefe → Panel → Administración → Discord → «Crear canales de logs». Crea la categoría `LOGS SPEEDWAY` con canales privados (solo Jefe y Encargado).

## Datos
Fotos de coches y carteles se guardan en D1 como base64 (el navegador las reduce a ≤1 MB antes de subirlas). Las migraciones están en `migrations/`; los cambios de esquema van siempre en un archivo nuevo.
