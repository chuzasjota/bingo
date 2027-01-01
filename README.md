# Bingo familiar

Hasta 40 jugadores por sala. La TV canta 75 bolas y cada celular recibe una tabla de 5 × 5 con centro libre.

Hay dos formas de jugar:

- **Con tele.** Abre `/tv.html` en la TV: crea la sala, canta las bolas y muestra el QR para entrar.
- **Sin tele, desde un celular.** En la página principal escribe tu nombre y toca **Crear una sala**. Eres el anfitrión y también juegas. Con **📤 Invitar** compartes el enlace por chat, así que sirve para jugar con gente que está en otros lugares. Desde **⚙️** eliges el modo, la velocidad y el modo fácil, empiezas, pausas o sacas jugadores, y cierras la sala. Cada celular canta las bolas con su propia voz; el botón 🔊/🔇 la enciende o la apaga. En las salas sin tele la voz viene encendida. Si el anfitrión se desconecta a media ronda, el juego se pausa y continúa cuando vuelve con su misma sesión.

## Publicar con Nginx Proxy Manager en el mismo VPS

Se asume que Nginx Proxy Manager (NPM) corre en Docker en el mismo host. El DNS del dominio debe apuntar al VPS. NPM recibe el tráfico web en 80 y 443. Mantén el panel de administración restringido. Bingo no publica puertos en el host.

### 1. Conecta los dos servicios

Crea una vez la red privada compartida.

```sh
docker network create bingo_proxy
```

En el Compose **de NPM**, agrega la red al servicio del proxy. Conserva sus redes actuales, incluida la de su base de datos. Si usa la red predeterminada y el servicio se llama `app`, integra este fragmento en las secciones existentes.

```yaml
services:
  app:
    networks:
      - default
      - bingo_proxy
networks:
  bingo_proxy:
    external: true
```

Desde la carpeta de NPM ejecuta `docker compose up -d`. Puede recrear el proxy y causar una interrupción breve. Solo el proxy y Bingo deben compartir esta red. [Guía de redes de NPM](https://nginxproxymanager.com/advanced-config/).

### 2. Construye Bingo

En la carpeta de Bingo copia la plantilla si todavía no tienes un archivo de configuración.

```sh
cp -n .env.ejemplo .env
```

Edita `.env` y sustituye el ejemplo por el dominio real. Usa solo el origen HTTPS, sin ruta.

```dotenv
PUBLIC_URL=https://bingo.midominio.com
```

El antiguo ajuste `PUERTO` ya no se usa. Arranca una sola instancia.

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
docker compose logs --tail=50 bingo
```

### 3. Configura el Proxy Host en NPM

| Campo | Valor |
| --- | --- |
| Domain Names | El dominio de PUBLIC_URL sin https:// |
| Scheme | http |
| Forward Hostname / IP | bingo |
| Forward Port | 3000 |
| Websockets Support | Activado |
| Cache Assets | Desactivado |
| SSL | Certificado válido para el dominio, por ejemplo Let's Encrypt |
| Force SSL | Activado |

NPM debe sobrescribir `X-Real-IP` con la IP del cliente. Es el [comportamiento predeterminado de NPM](https://github.com/NginxProxyManager/nginx-proxy-manager/blob/develop/docker/rootfs/etc/nginx/conf.d/include/proxy.conf). Compose activa `TRUST_NPM=1` para aplicar límites por IP. Si recibes un 502 revisa la red compartida y el puerto. Si la pantalla carga sin mostrar el código, comprueba que coincidan el dominio y PUBLIC_URL, que NPM envíe X-Real-IP y que WebSocket esté activado.

### 4. Comprueba el despliegue

Abre `https://bingo.midominio.com/tv.html`. Escanea el QR de jugador desde un celular y recarga para verificar que conserva la tabla. Abre el QR de control en la TV y escanéalo desde otro celular. Inicia la ronda y confirma que los números coinciden en todas las pantallas.

- El QR de control caduca a los dos minutos, al cerrar el diálogo o al usarlo. Cada control vinculado tiene permisos de anfitrión hasta el cierre de la sala. La credencial del control se guarda en la pestaña. Se permiten diez vinculaciones por sala.
- Cualquier visitante puede crear una sala. Quien conozca el código puede entrar como jugador. Expulsar invalida la sesión y retira sus conexiones. La persona puede volver a registrarse como jugador nuevo si conserva el código.
- Se permiten hasta 100 salas y 1 000 conexiones simultáneas por proceso. Por IP se permiten 100 conexiones simultáneas, 10 creaciones por minuto y 3 salas abiertas a la vez. El contenedor se limita a 256 MB de memoria y un núcleo de CPU; si los supera, Docker lo reinicia sin afectar al resto del VPS. Son límites preventivos, no una garantía de capacidad.
- Las salas sin conexiones se eliminan tras aproximadamente 30 minutos, o de uno a dos minutos si nunca tuvieron jugadores o ya no quedan registrados. Las salas y las sesiones viven en memoria. Reiniciar el servicio termina las partidas.

### Actualizar entre partidas

```sh
git pull --ff-only
docker compose build --pull
docker compose up -d
```

## Desarrollo y pruebas locales

Con Node.js 24, sin proxy y sin exportar las variables de producción, ejecuta lo siguiente.

```sh
npm ci
npm test
npm start
```

Las pruebas arrancan un servidor temporal en loopback, simulan las cabeceras del proxy y ejecutan una partida de 40 jugadores. Para jugar localmente abre http://localhost:3001/tv.html. El servidor local no carga el archivo .env de Compose.
