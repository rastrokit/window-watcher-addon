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
    id: 'observer',
    kind: 'capability',
    label: 'Window Watcher',
    description:
      'Configuração e status da captura local da janela ativa para sugestões automáticas.',
    requiresAuth: false,
    groups: [
      {
        id: 'status-and-privacy',
        label: 'Status e Privacidade',
        description:
          'Acompanhe se a captura está operando e ajuste filtros de privacidade.',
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
            label: 'Status da Janela em Foco',
            description:
              'Diagnóstico em tempo real do aplicativo em foco (use para conferir ou ignorar um app).',
            providerId: 'window-watcher.active-now',
            actions: [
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
        id: 'automation-rules',
        label: 'Regras de Associação Automática',
        description:
          'Blocos capturados que corresponderem às regras geram sugestões direto na tela de Apontamentos.',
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
