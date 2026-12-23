import { useState } from 'react';
import type { StepProps } from './WizardShell';
import { CYBERPUNK_ROLES } from '@shared/types/character';
import type { CyberpunkRole } from '@shared/types/character';
import { ROLE_CONCEPTS } from '@shared/data/roleConcepts';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { MethodPicker } from './MethodPicker';
import { OriginPicker } from './OriginPicker';
import { LockToggle } from './LockToggle';
import { isFieldLocked } from './wizardState';
import { useWizardCatalog } from './useWizardCatalog';
import { catalogAvailability } from './wizardCatalog';
import { LIFEPATH_MAX_CHARS, rollLifepath } from './lifepathRoller';

export function StepBasics({ state, dispatch, warnings }: StepProps) {
  const [nameTouched, setNameTouched] = useState(false);
  const { catalog, status, snapshotVersion } = useWizardCatalog();
  const lifepathRows = catalog.lifepath;
  const lifepathLocked = isFieldLocked(state, 'lifepath');

  const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setNameTouched(true);
    dispatch({
      type: 'SET_FIELD',
      field: 'name',
      value: e.target.value.slice(0, 100),
    });
  };

  const handleHandleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    dispatch({
      type: 'SET_FIELD',
      field: 'handle',
      value: e.target.value.slice(0, 100),
    });
  };

  const handleRoleChange = (value: string) => {
    dispatch({
      type: 'SET_FIELD',
      field: 'role',
      value: value as CyberpunkRole,
    });
  };

  const handleLifepathChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    dispatch({
      type: 'SET_FIELD',
      field: 'lifepath',
      value: e.target.value.slice(0, LIFEPATH_MAX_CHARS),
    });
  };

  // #260: roll the extracted tables; fills an empty field, otherwise appends after a blank line (text stays editable).
  const handleRollLifepath = () => {
    const rolled = rollLifepath(lifepathRows, state.character.role, Math.random);
    if (!rolled) return;
    const current = state.character.lifepath ?? '';
    dispatch({
      type: 'SET_FIELD',
      field: 'lifepath',
      value: (current.trim() ? `${current}\n\n${rolled}` : rolled).slice(0, LIFEPATH_MAX_CHARS),
    });
  };

  const showNameError = nameTouched && !state.character.name?.trim();

  return (
    <div className="space-y-5">
      {!state.editing && <MethodPicker state={state} dispatch={dispatch} />}

      {/* Name Field */}
      <div>
        <label className="text-sm font-medium text-text-muted mb-1 block">
          Name <span className="text-neon-red">*</span>
        </label>
        <div className="flex gap-2">
          <Input
            value={state.character.name ?? ''}
            onChange={handleNameChange}
            disabled={isFieldLocked(state, 'name')}
            placeholder="Enter character name"
            className="flex-1"
          />
          <LockToggle
            locked={isFieldLocked(state, 'name')}
            onToggle={() => dispatch({ type: 'TOGGLE_LOCK', field: 'name' })}
          />
        </div>
        {showNameError && (
          <p className="text-neon-red text-xs mt-1">Name is required</p>
        )}
      </div>

      {/* Handle Field */}
      <div>
        <label className="text-sm font-medium text-text-muted mb-1 block">
          Handle
        </label>
        <div className="flex gap-2">
          <Input
            value={state.character.handle ?? ''}
            onChange={handleHandleChange}
            disabled={isFieldLocked(state, 'handle')}
            placeholder="Enter character handle"
            className="flex-1"
          />
          <LockToggle
            locked={isFieldLocked(state, 'handle')}
            onToggle={() => dispatch({ type: 'TOGGLE_LOCK', field: 'handle' })}
          />
        </div>
      </div>

      {/* Role Field */}
      <div>
        <label className="text-sm font-medium text-text-muted mb-1 block">
          Role <span className="text-neon-red">*</span>
        </label>
        <div className="flex gap-2">
          <Select
            value={state.character.role ?? ''}
            onValueChange={handleRoleChange}
            disabled={isFieldLocked(state, 'role')}
          >
            <SelectTrigger className="flex-1">
              <SelectValue placeholder="Select a role" />
            </SelectTrigger>
            <SelectContent className="max-w-[var(--radix-select-content-available-width)]">
              {CYBERPUNK_ROLES.map((role) => (
                <SelectItem
                  key={role}
                  value={role}
                  description={`${ROLE_CONCEPTS[role].concept} (Core PDF p.${ROLE_CONCEPTS[role].page})`}
                >
                  {role}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <LockToggle
            locked={isFieldLocked(state, 'role')}
            onToggle={() => dispatch({ type: 'TOGGLE_LOCK', field: 'role' })}
          />
        </div>
      </div>

      <OriginPicker state={state} dispatch={dispatch} warnings={warnings} />

      {/* Lifepath Field */}
      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="text-sm font-medium text-text-muted block">
            Lifepath
          </label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleRollLifepath}
            disabled={lifepathLocked || lifepathRows.length === 0}
          >
            Roll Lifepath
          </Button>
        </div>
        {lifepathRows.length === 0 && (
          <div className="mb-2">
            <CatalogNotice availability={catalogAvailability(status, snapshotVersion, lifepathRows)} label="lifepath tables" />
          </div>
        )}
        <div className="flex gap-2">
          <textarea
            value={state.character.lifepath ?? ''}
            onChange={handleLifepathChange}
            disabled={lifepathLocked}
            placeholder="Enter character backstory and history"
            rows={6}
            className="flex w-full rounded-none border border-border bg-void px-3 py-2 text-sm text-text ring-offset-surface placeholder:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neon-cyan focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 flex-1"
          />
          <LockToggle
            locked={lifepathLocked}
            onToggle={() =>
              dispatch({ type: 'TOGGLE_LOCK', field: 'lifepath' })
            }
          />
        </div>
      </div>
    </div>
  );
}
