# ¿Dónde está el coche?

Web familiar para apuntar y ver dónde están aparcados los dos coches.

1. Al bajar del coche, abre la web: el mapa se centra en tu posición.
2. Si hace falta, mueve el mapa para ajustar la zona aproximada.
3. Toca **Aparcar aquí** en el coche que sea. Se puede deshacer.

Para buscar un coche, toca su nombre: lo enseña en el mapa y **Cómo llegar** abre Google Maps andando.

## Cómo está hecha

Un Worker de Cloudflare (`src/worker.js`) con base de datos D1, y HTML, CSS y JS sin frameworks en `public/`,
que `scripts/embed.mjs` empaqueta dentro del Worker al publicar.
Los coches están en `src/worker.js`.

El mapa (Leaflet, en `public/vendor/`) y los nombres de calle salen de OpenStreetMap, sin clave. Por eso OpenStreetMap recibe
la zona del mapa que se mira y las coordenadas de cada aparcamiento, sin nombres ni matrículas.

## Uso

```sh
npm install
echo 'FAMILY_CODE=prueba' > .dev.vars   # solo para probar en local
npm run dev
npm test
```

El acceso se protege con el secreto `FAMILY_CODE`. Usad algo largo; si lo cambiáis, habrá que volver a entrar en los móviles.

```sh
npm run deploy
npx wrangler secret put FAMILY_CODE
```
