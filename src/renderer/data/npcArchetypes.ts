export interface NpcArchetype {
  id: string;
  label: string;
  defaults: {
    relationship: 'friendly' | 'neutral' | 'hostile' | 'allied' | 'enemy';
    organization?: string;
    position?: string;
    backstory?: string;
  };
}

export const NPC_ARCHETYPES: NpcArchetype[] = [
  {
    id: 'contact',
    label: 'Contact',
    defaults: { relationship: 'friendly' },
  },
  {
    id: 'fixer',
    label: 'Fixer',
    defaults: {
      relationship: 'neutral',
      position: 'Fixer',
      backstory: 'A well-connected middleman who brokers jobs and trades in information.',
    },
  },
  {
    id: 'ripperdoc',
    label: 'Ripperdoc',
    defaults: {
      relationship: 'neutral',
      position: 'Ripperdoc',
      backstory: 'A chrome-dealer operating out of a back-alley clinic.',
    },
  },
  {
    id: 'corpo',
    label: 'Corporate',
    defaults: {
      relationship: 'neutral',
      position: 'Corporate Agent',
      organization: 'Unknown Corp',
    },
  },
  {
    id: 'ganger',
    label: 'Ganger',
    defaults: {
      relationship: 'hostile',
      organization: 'Unknown Gang',
      position: 'Street Enforcer',
    },
  },
  {
    id: 'netrunner',
    label: 'Netrunner',
    defaults: { relationship: 'neutral', position: 'Netrunner' },
  },
  {
    id: 'nomad',
    label: 'Nomad',
    defaults: {
      relationship: 'neutral',
      position: 'Nomad',
      organization: 'Unknown Pack',
    },
  },
  {
    id: 'cop',
    label: 'NCPD',
    defaults: {
      relationship: 'neutral',
      position: 'NCPD Officer',
      organization: 'NCPD',
    },
  },
  {
    id: 'media',
    label: 'Media',
    defaults: { relationship: 'neutral', position: 'Investigative Reporter' },
  },
  {
    id: 'enemy',
    label: 'Enemy',
    defaults: { relationship: 'enemy' },
  },
];
