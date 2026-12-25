import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { AssignCharacterDialog } from './AssignCharacterDialog';

interface CharacterEmptyStateProps {
  variant: 'no-characters' | 'no-campaign-character';
  onCreateCharacter: () => void;
  /** The campaign shown on the page, which gets the chosen character; not always the active one (#742). */
  campaignId?: string;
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

export function CharacterEmptyState({ variant, onCreateCharacter, campaignId }: CharacterEmptyStateProps) {
  const [assignDialogOpen, setAssignDialogOpen] = useState(false);
  const { title, description } = messages[variant];

  return (
    <div className="flex flex-col items-center justify-center py-20">
      <h2 className="text-xl font-bold text-text mb-2">{title}</h2>
      <p className="text-text-muted text-sm text-center max-w-md">{description}</p>
      {variant === 'no-campaign-character' ? (
        <>
          <p className="text-muted-foreground">
            Assign a character to this campaign
          </p>
          <Button onClick={() => setAssignDialogOpen(true)}>
            Choose Character
          </Button>
          <AssignCharacterDialog
            open={assignDialogOpen}
            onOpenChange={setAssignDialogOpen}
            campaignId={campaignId ?? ''}
          />
        </>
      ) : (
        <Button
          onClick={onCreateCharacter}
          className="mt-6"
        >
          Create Character
        </Button>
      )}
    </div>
  );
}
