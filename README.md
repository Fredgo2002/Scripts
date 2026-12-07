# Scripts

## compare_acosux_cycles.js

Compara, piscina por piscina, el ciclo local mas reciente con la corrida mas reciente de Acosux.

### Requisitos

- Node.js
- Dependencias: `npm install axios`

### Credenciales

Al ejecutar el script pide por consola, en este orden:

1. Usuario y clave de Lukmar
2. Usuario y clave de Acosux

La clave se escribe oculta. Nada se guarda en disco (ni `.env` ni `.tokens.env`): los tokens se piden en cada ejecucion y solo viven en memoria. Hace falta una consola interactiva.

- Lukmar: `POST /api/auth/login`.
- Acosux: `GET /token/<usuario>/<clave>/30` (token de 30 dias).

### Uso

```
node compare_acosux_cycles.js [--all] [--activate]
```

- `--all`: muestra tambien las piscinas que coinciden en todo.
- `--activate`: ofrece activar (con confirmacion) los ciclos sembrados en Acosux. Modifica datos reales.
