# @rastrokit/window-watcher-addon

## 0.3.10

### Patch Changes

- 86734e9: Update @rastrokit/sdk to ^0.24.0 and
  equiredApiVersion to >=0.24.0.

## 0.3.9

### Patch Changes

- 125399c: Fix corrupted accented text in the addon catalog descriptions.

## 0.3.8

### Patch Changes

- 24393d0: Update `@rastrokit/sdk` to `^0.23.0` and `requiredApiVersion` to `>=0.23.0`.

## 0.3.7

### Patch Changes

- 15bc121: Update @rastrokit/sdk dependency to ^0.22.0.

## 0.3.6

### Patch Changes

- 0005633: Update @rastrokit/sdk dependency to ^0.21.0.

## 0.3.5

### Patch Changes

- 1aaa91b: Restore Portuguese accents in the full addon description.

## 0.3.4

### Patch Changes

- 82ed394: Sign the catalog receipt embedded in official release packages so the desktop can verify the addon tier and files.

## 0.3.3

### Patch Changes

- 5d5beb3: Atualiza @rastrokit/sdk e
  equiredApiVersion para >=0.20.0.

## 0.3.2

### Patch Changes

- e9dae17: Update @rastrokit/sdk to ^0.19.0 and requiredApiVersion to >=0.19.0.

## 0.3.1

### Patch Changes

- 20ea477: Upgrade `@rastrokit/sdk` to `^0.18.0`.

## 0.3.0

### Minor Changes

- 2b1dc97: Migrate capability from `watcher` to `observer` in manifest and settings schema and upgrade `@rastrokit/sdk` to `^0.17.0`.

## 0.2.2

### Patch Changes

- f6f9236: Empacota `@rastrokit/sdk` diretamente no bundle standalone `dist/index.js` (`noExternal: [/.*/]`) para evitar erro `IMPORT_FAILED` ao carregar o `.tladdon` instalado.

## 0.2.1

### Patch Changes

- 14ebadd: Padroniza o identificador do addon para o namespace oficial da organização (`rastrokit-window-watcher`) para publicação no catálogo.

## 0.2.0

### Minor Changes

- 4cac60e: Adiciona captura event-driven de janela ativa no Windows (SetWinEventHook), enriquecimento de ícones em cache, separação por título de janela e atualização para `@rastrokit/sdk@^0.16.0`.
