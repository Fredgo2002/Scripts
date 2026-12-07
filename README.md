# Scripts

## compare_acosux_cycles.js

Compara, piscina por piscina, el ciclo local mas reciente con la corrida mas reciente de Acosux.

### Requisitos

- Node.js
- Dependencias: `npm install axios`

### Credenciales y tokens

El usuario y la clave **nunca se guardan**. El script solo los pide por consola (la clave se escribe oculta) cuando necesita un token nuevo:

1. Usuario y clave de Lukmar (si no hay un token vigente de Lukmar)
2. Usuario y clave de Acosux (si no hay un token vigente de Acosux)

Los tokens si se guardan en `.tokens.env` (esta en `.gitignore`, no se sube al repositorio) y se reutilizan hasta que estan por vencer; entonces el script vuelve a pedir las credenciales. Para forzar tokens nuevos, borrar `.tokens.env`. Hace falta una consola interactiva para ingresar las credenciales.

- Lukmar: `POST /api/auth/login`, el token dura 7 dias.
- Acosux: `GET /token/<usuario>/<clave>/30`, el token dura 30 dias.

### Uso

```
node compare_acosux_cycles.js [--all] [--activate]
```

- `--all`: muestra tambien las piscinas que coinciden en todo.
- `--activate`: ofrece activar (con confirmacion) los ciclos sembrados en Acosux. Modifica datos reales.
