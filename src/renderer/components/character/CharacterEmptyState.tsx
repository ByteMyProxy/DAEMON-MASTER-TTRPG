interface CharacterEmptyStateProps {
  variant: 'no-characters' | 'no-campaign-character';
}

const messages: Record<CharacterEmptyStateProps['variant'], { title: string; description: string }> = {
  'no-characters': {
    title: 'No Characters Yet',
    description: 'Create a campaign and start playing to build your first character.',
  },
  'no-campaign-character': {
    title: 'No Character in This Campaign',
    description: 'Start a game session to create one.',
  },
};

export function CharacterEmptyState({ variant }: CharacterEmptyStateProps) {
  const { title, description } = messages[variant];

  return (
    <div className="flex flex-col items-center justify-center py-20">
      <h2 className="text-xl font-bold text-text mb-2">{title}</h2>
      <p className="text-text-muted text-sm text-center max-w-md">{description}</p>
    </div>
  );
}
