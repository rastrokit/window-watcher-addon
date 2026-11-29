import type {
  AddonSettingsField,
  AddonSettingsSchema,
  AddonSettingsTab,
} from '@rastrokit/sdk'

const ruleFields: readonly AddonSettingsField[] = [
  { id: 'name', type: 'text', label: 'Nome da regra', required: true },
  { id: 'enabled', type: 'boolean', label: 'Ativa', defaultValue: true },
  {
    id: 'appPattern',
    type: 'text',
    label: 'Aplicativo (trecho ou regex)',
    description: 'Ex.: Code, WebStorm, Figma ou chrome',
  },
  {
    id: 'titlePattern',
    type: 'text',
    label: 'Título da janela (trecho ou regex)',
    description: 'Ex.: PROJ-123, #450 ou metric-context',
  },
  {
    id: 'destination',
    type: 'task-reference',
    label: 'Tarefa de destino',
    includeMetadata: true,
    required: true,
  },
]

export function createWindowWatcherTab(): AddonSettingsTab {
  return {
    id: 'watcher',
    kind: 'capability',
    label: 'Window Watcher',
    description:
      'Captura local da janela ativa para sugerir blocos de apontamento no fechamento do dia.',
    requiresAuth: false,
    groups: [
      {
        id: 'capture',
        label: 'Captura e Privacidade',
        fields: [
          {
            id: 'enabled',
            type: 'boolean',
            label: 'Ativar captura de janela ativa',
            defaultValue: true,
          },
          {
            id: 'minBlockMinutes',
            type: 'number',
            label: 'Duração mínima do bloco (minutos)',
            description:
              'Blocos menores que este limite são descartados para evitar ruído.',
            defaultValue: 5,
          },
          {
            id: 'mergeGapSeconds',
            type: 'number',
            label: 'Tolerância para alternâncias rápidas (segundos)',
            description:
              'Micro-trocas menores que este intervalo continuam consolidadas no mesmo bloco.',
            defaultValue: 90,
          },
          {
            id: 'ignoredApps',
            type: 'text',
            label: 'Aplicativos ignorados (privacidade)',
            description:
              'Lista separada por vírgula. Ex.: whatsapp,spotify,1password',
            defaultValue: 'whatsapp,spotify,1password,bitwarden',
          },
          {
            id: 'defaultDestination',
            type: 'task-reference',
            label: 'Tarefa padrão (fallback opcional)',
            description:
              'Usada quando nenhuma regra corresponder ao aplicativo ou título.',
            includeMetadata: true,
          },
          {
            id: 'rules',
            type: 'collection',
            label: 'Regras de associação',
            itemLabel: 'Regra de Janela',
            enabledFieldId: 'enabled',
            allowReorder: true,
            allowDuplicate: true,
            fields: ruleFields,
          },
        ],
      },
    ],
  }
}

export function createWindowWatcherSettingsSchema(): AddonSettingsSchema {
  return [createWindowWatcherTab()]
}
