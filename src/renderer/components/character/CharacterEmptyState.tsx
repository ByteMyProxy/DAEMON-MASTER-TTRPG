import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';

interface CharacterEmptyStateProps {
  variant: 'no-characters' | 'no-campaign-character';
}

const messages: Record<CharacterEmptyStateProps['variant'], { title: string; description: string }> = {
  'no-characters': {
    title: 'No Characters Yet',
    description: 'Create your first character to get started.',
  },
  'no-campaign-character': {
    title: 'No Character in This Campaign',
    description: 'Create a character or start a game session.',
  },
};

export function CharacterEmptyState({ variant }: CharacterEmptyStateProps) {
  const navigate = useNavigate();
  const { title, description } = messages[variant];

  return (
    <div className="flex flex-col items-center justify-center py-20">
      <h2 className="text-xl font-bold text-text mb-2">{title}</h2>
      <p className="text-text-muted text-sm text-center max-w-md">{description}</p>
      <Button
        onClick={() => navigate('/character/create')}
        className="mt-6"
      >
        Create Character
      </Button>
    </div>
  );
}
