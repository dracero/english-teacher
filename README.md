# english-teacher

Aplicación multimodal con chat de texto (búsqueda web y análisis de URLs) y sesión en vivo por voz/video usando Gemini Live API, con **rotación automática de múltiples API Keys** y **100% compatible con Vercel Serverless** (sin necesidad de un servidor WebSocket propio).

## Cómo funciona la sesión en vivo en Vercel (sin servidor WebSocket)

1. El navegador llama a `POST /api/live-token` (Vercel Serverless Function).
2. El servidor usa el pool de claves (`GEMINI_API_KEYS` / `GEMINI_API_KEY_*`) para emitir un **token efímero de un solo uso** (`ai.authTokens.create`) restringido al modelo, voz e instrucciones del sistema — sin exponer nunca tus API Keys maestras.
3. El navegador abre la conexión WebSocket **directamente contra Google Gemini Live** usando únicamente ese token efímero.
4. Si una clave falla o agota su cuota (`429`), el servidor rota automáticamente a la siguiente clave disponible.

## Configuración de múltiples API Keys

En **Vercel → Settings → Environment Variables** (o en tu `.env` local), configura tus claves usando cualquiera de estos formatos:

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

## Deploy en Vercel

1. Importa `dracero/english-teacher` en [Vercel](https://vercel.com/new).
2. Vercel detectará `vercel.json` automáticamente (`vite build` + Serverless Functions en `/api/chat`, `/api/live-token` y `/api/health`).
3. Agrega `GEMINI_API_KEYS` (o `GEMINI_API_KEY_1`, `GEMINI_API_KEY_2`, ...) en Environment Variables.
4. Haz clic en **Deploy**. Tanto el chat como el modo en vivo (voz + cámara/pantalla) funcionarán directamente en Vercel.

## Desarrollo local

```bash
npm install
cp .env.example .env
# Agrega tus claves en .env
npm run dev
```

Abre `http://localhost:3000`.
