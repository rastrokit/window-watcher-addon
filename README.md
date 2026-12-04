# Window Watcher Addon (`rastrokit-window-watcher`)

Addon oficial gratuito (**Apache-2.0**) para o **Rastro** (`capabilities: [watcher]`).

## O que ele faz
- Captura localmente o aplicativo e título da janela ativa (Windows, macOS e Linux).
- Respeita lista de aplicativos ignorados por privacidade (`whatsapp`, `spotify`, `1password`, etc.).
- Escuta eventos nativos de ociosidade (`system:idle` / `system:active`) do core para pausar blocos automaticamente em períodos AFK.
- Agrupa micro-trocas rápidas e descarta blocos abaixo da duração mínima configurada.
- Aplica regras determinísticas (regex em app/título → tarefa de destino) e gera sugestões revisáveis via `core.timeEntries.createSuggestion`.

## Desenvolvimento

```bash
yarn install
yarn typecheck
yarn test
yarn build
```
