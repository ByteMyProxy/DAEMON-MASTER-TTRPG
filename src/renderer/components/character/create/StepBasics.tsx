import { useState } from 'react';
import type { StepProps } from './WizardShell';
import type { CyberpunkRole } from '@shared/types/character';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { LockToggle } from './LockToggle';
import { isFieldLocked } from './wizardState';

const ROLES: CyberpunkRole[] = [
  'Solo',
  'Netrunner',
  'Tech',
  'Medtech',
  'Media',
  'Exec',
  'Lawman',
  'Fixer',
  'Nomad',
  'Rockerboy',
];

export function StepBasics({ state, dispatch, warnings }: StepProps) {
  const [nameTouched, setNameTouched] = useState(false);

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
      value: e.target.value.slice(0, 5000),
    });
  };

  const showNameError = nameTouched && !state.character.name?.trim();

  return (
    <div className="space-y-5">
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
            <SelectContent>
              {ROLES.map((role) => (
                <SelectItem key={role} value={role}>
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

      {/* Lifepath Field */}
      <div>
        <label className="text-sm font-medium text-text-muted mb-1 block">
          Lifepath
        </label>
        <div className="flex gap-2">
          <textarea
            value={state.character.lifepath ?? ''}
            onChange={handleLifepathChange}
            disabled={isFieldLocked(state, 'lifepath')}
            placeholder="Enter character backstory and history"
            rows={6}
            className="flex w-full rounded-none border border-border bg-void px-3 py-2 text-sm text-text ring-offset-surface placeholder:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neon-cyan focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 flex-1"
          />
          <LockToggle
            locked={isFieldLocked(state, 'lifepath')}
            onToggle={() =>
              dispatch({ type: 'TOGGLE_LOCK', field: 'lifepath' })
            }
          />
        </div>
      </div>
    </div>
  );
}
