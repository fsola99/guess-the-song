# ¿Qué tema es?

Juego de adivinar el tema, con salas y botón para cada persona. HTML y JS sin frameworks ni dependencias, más dos funciones de Vercel. Las salas se guardan en Redis (Upstash, plan gratis) porque las funciones de Vercel no tienen memoria entre pedidos.

## Subirlo a Vercel

1. En [vercel.com/new](https://vercel.com/new) importá este repo y tocá **Deploy**. No hay que cambiar nada.
2. En [vercel.com/marketplace/upstash](https://vercel.com/marketplace/upstash) instalá **Upstash for Redis**, plan gratis, región São Paulo si aparece, y conectala a este proyecto. Las variables se cargan solas.
3. Volvé a publicar para que las tome: **Deployments** → menú del último → **Redeploy**, o subí cualquier commit.

Compartí la dirección de producción (`tu-proyecto.vercel.app`). Las otras, con letras al azar en el medio, pueden pedir iniciar sesión en Vercel.

## Probarlo en tu máquina

`npm run local` (Node 20 o más). También muestra la dirección para entrar desde celulares en el mismo wifi.

## Archivos

- `lib/game.js`: reglas, turnos, orden de los botones y puntos.
- `lib/store.js`: guardado de las salas.
- `api/room.js`: única entrada del juego. `api/search.js`: buscador de temas (iTunes y, si falla, Deezer).
- `public/`: la página.

Una sala se borra a las 12 horas sin actividad.
