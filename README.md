# Scripts

## compare_acosux_cycles.js

Compara, piscina por piscina, el ciclo local mas reciente con la corrida mas reciente de Acosux.

### Requisitos

- Node.js
- Dependencias: `npm install axios`

### Configuracion

Crear un archivo `.env` junto al script con las credenciales (el archivo esta en `.gitignore`, no se sube al repositorio):

```
LUKMAR_USER=lukmar
LUKMAR_PASSWORD=<contrasena de lukmar>
ACOSUX_USER=adminbio
ACOSUX_PASSWORD=<contrasena de acosux>
ACOSUX_TOKEN_DAYS=30
```

`ACOSUX_TOKEN_DAYS` es opcional (por defecto 30).

### Tokens

No hay que cambiarlos a mano. El script los pide solo y los guarda en `.tokens.env` (se crea automaticamente y tambien esta en `.gitignore`):

- Lukmar: `POST /api/auth/login`, el token dura 7 dias.
- Acosux: `GET /token/<usuario>/<clave>/<dias>`, dura los dias pedidos (30).

Cada token se reutiliza hasta que esta por vencer; entonces se pide uno nuevo. Para forzar tokens nuevos, borrar `.tokens.env`.

### Uso

```
node compare_acosux_cycles.js [--all] [--activate]
```

- `--all`: muestra tambien las piscinas que coinciden en todo.
- `--activate`: ofrece activar (con confirmacion) los ciclos sembrados en Acosux. Modifica datos reales.
