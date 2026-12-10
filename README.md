# english-teacher

Aplicación multimodal con chat de texto (búsqueda web y análisis de URLs) y sesión en vivo por voz/video usando Gemini API, con **rotación automática de múltiples API Keys** en caso de error o cuota agotada (`429`, clave inválida, errores temporales) y lista para desplegar en **Vercel**.

## Configuración de múltiples API Keys (rotación automática)

El servidor carga automáticamente todas las claves disponibles desde las variables de entorno (nunca expuestas al navegador) y rota a la siguiente clave cuando alguna falla o alcanza su límite de cuota:

- **Opción 1 (recomendada):** `GEMINI_API_KEYS` separadas por coma:
  ```env
  GEMINI_API_KEYS=clave_1,clave_2,clave_3
  ```
- **Opción 2:** Variables numeradas:
  ```env
  GEMINI_API_KEY_1=clave_1
  GEMINI_API_KEY_2=clave_2
  GEMINI_API_KEY_3=clave_3
  ```
- **Opción 3:** Clave única tradicional (`GEMINI_API_KEY`).

Puedes combinar cualquiera de estas opciones; las claves duplicadas se omiten automáticamente.

## Deploy en Vercel

1. Importa este repositorio (`dracero/english-teacher`) en [Vercel](https://vercel.com/new).
2. Vercel detectará `vercel.json` automáticamente (`vite build` + Serverless Functions en `/api/chat` y `/api/health`).
3. En **Settings → Environment Variables**, agrega `GEMINI_API_KEYS` (o `GEMINI_API_KEY_1`, `GEMINI_API_KEY_2`, ...).
4. Haz clic en **Deploy**.

> **Nota sobre la sesión en vivo (`/live`):** El chat de texto (`/api/chat`) y el estado (`/api/health`) funcionan de forma nativa en Vercel Serverless Functions. Como Vercel Serverless no mantiene conexiones WebSocket persistentes, si deseas usar el modo de voz/video en vivo desde tu deploy en Vercel, despliega `server.ts` en un host compatible con WebSockets (como Cloud Run, Render o Railway) y configura la variable `VITE_LIVE_WS_URL` (por ejemplo, `wss://tu-backend.run.app/live`) en Vercel.

## Desarrollo local

```bash
npm install
cp .env.example .env
# Agrega tus claves en .env
npm run dev
```

Abre `http://localhost:3000`.
