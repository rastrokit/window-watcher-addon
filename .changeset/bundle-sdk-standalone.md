---
"@rastrokit/window-watcher-addon": patch
---

Empacota `@rastrokit/sdk` diretamente no bundle standalone `dist/index.js` (`noExternal: [/.*/]`) para evitar erro `IMPORT_FAILED` ao carregar o `.tladdon` instalado.
