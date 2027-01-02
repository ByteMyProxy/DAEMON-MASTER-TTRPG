import { ROLE_RANK_ERRORS } from '@shared/rules/roleRanks';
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
import { MethodPicker } from './MethodPicker';
import { OriginPicker } from './OriginPicker';
import { LockToggle } from './LockToggle';
import { hasSeveralRoles, isFieldLocked } from './wizardState';
import { LifepathEditor } from './LifepathEditor';
import { LifepathView } from '../LifepathView';
import { LIFEPATH_MAX_CHARS } from './lifepathRoller';

export function StepBasics({ state, dispatch, warnings }: StepProps) {
  const [nameTouched, setNameTouched] = useState(false);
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

  const several = hasSeveralRoles(state);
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
            disabled={isFieldLocked(state, 'role') || several}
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
        {several && <p className="mt-1 text-xs text-text-muted">{ROLE_RANK_ERRORS.SEVERAL} (Core PDF p.144).</p>}
      </div>

      <OriginPicker state={state} dispatch={dispatch} warnings={warnings} />

      {/* Lifepath: the structured results (#490), then the player's own notes */}
      <div>
        <div className="mb-1 flex items-center justify-between">
          <p className="text-sm font-medium text-text-muted">Lifepath</p>
          <LockToggle locked={lifepathLocked} onToggle={() => dispatch({ type: 'TOGGLE_LOCK', field: 'lifepath' })} />
        </div>
        {state.editing ? (
          <>
            <LifepathView record={state.character.lifepath_record} />
            <p className="mt-1 text-xs text-text-muted">Change these on the character sheet, in the Status tab.</p>
          </>
        ) : (
          <LifepathEditor
            record={state.character.lifepath_record}
            role={state.character.role}
            disabled={lifepathLocked}
            onChange={(record) => dispatch({ type: 'SET_FIELD', field: 'lifepath_record', value: record })}
          />
        )}
      </div>
      <div>
        <label htmlFor="wizard-lifepath-notes" className="text-sm font-medium text-text-muted mb-1 block">
          Backstory notes
        </label>
        <textarea
          id="wizard-lifepath-notes"
          value={state.character.lifepath ?? ''}
          onChange={handleLifepathChange}
          disabled={lifepathLocked}
          placeholder="Enter character backstory and history"
          rows={4}
          className="flex w-full rounded-none border border-border bg-void px-3 py-2 text-sm text-text ring-offset-surface placeholder:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neon-cyan focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        />
      </div>
    </div>
  );
}
