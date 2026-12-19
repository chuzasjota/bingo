# Bingo familiar

Hasta 40 jugadores por sala. La tele canta 75 bolas y cada celular recibe una tabla de 5 × 5 con el centro libre. Marca los números cantados y pulsa ¡BINGO! al completar el patrón elegido.

## Instalación local o en VPS

Copia .env.ejemplo a .env. Configura PUBLIC_URL con la dirección accesible desde los celulares (por ejemplo https://bingo.tudominio.com). Para usar un proxy inverso dirige ese dominio al puerto 3001 y habilita WebSocket. Ejecuta docker compose up -d en esta carpeta.

Abre /tv.html en la tele. Los jugadores escanean el QR o entran en / con el código de la sala. El anfitrión puede compartir el QR de control con quien dirigirá la ronda.

Para actualizar desde main ejecuta git pull --ff-only y docker compose up -d --force-recreate entre partidas. Al reiniciar se pierden las salas en memoria.

## Pruebas

Ejecuta node --test con Node 20. Para simular 40 jugadores, inicia el servicio en localhost:3001 y ejecuta npm install --no-save socket.io-client@4 y node scripts/simulation.cjs en una copia de pruebas.
