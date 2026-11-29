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

const convertModalFields: readonly AddonSettingsField[] = [
  {
    id: 'targetTask',
    type: 'task-reference',
    label: 'Tarefa de destino para o apontamento',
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
        id: 'live-capture',
        label: 'Captura e Janela Ativa Agora',
        description:
          'Controle a captura em segundo plano e acompanhe a janela em foco no momento.',
        fields: [
          {
            id: 'enabled',
            type: 'boolean',
            label: 'Ativar captura de janela ativa',
            defaultValue: true,
          },
          {
            id: 'activeWindowNow',
            type: 'operational-list',
            label: 'Janela Ativa Agora',
            description:
              'Mostra o aplicativo em foco e permite encerrar o bloco atual ou ignorar o app.',
            providerId: 'window-watcher.active-now',
            actions: [
              {
                id: 'flush-current-block',
                label: 'Encerrar Bloco Agora',
                variant: 'default',
              },
              {
                id: 'ignore-app',
                label: 'Ignorar este App',
                variant: 'outline',
              },
            ],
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
        ],
      },
      {
        id: 'captured-history',
        label: 'Janelas Capturadas Recentemente',
        description:
          'Sessões capturadas localmente que podem ser transformadas em apontamento ou descartadas.',
        fields: [
          {
            id: 'recentWindows',
            type: 'operational-list',
            label: 'Sessões Capturadas',
            description:
              'Converta qualquer bloco capturado em uma sugestão/apontamento ou ignore o aplicativo.',
            providerId: 'window-watcher.recent-sessions',
            actions: [
              {
                id: 'convert-to-entry',
                label: 'Transformar em Apontamento',
                variant: 'default',
                fields: convertModalFields,
              },
              {
                id: 'ignore-app',
                label: 'Ignorar App',
                variant: 'outline',
              },
              {
                id: 'dismiss-session',
                label: 'Descartar',
                variant: 'destructive',
              },
            ],
          },
        ],
      },
      {
        id: 'automation-rules',
        label: 'Regras de Associação Automática',
        fields: [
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
