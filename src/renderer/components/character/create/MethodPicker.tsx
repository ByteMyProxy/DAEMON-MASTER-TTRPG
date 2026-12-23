import { useWizardCatalog } from './useWizardCatalog';
import { catalogAvailability } from './wizardCatalog';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { CREATION_METHODS, DEFAULT_CREATION_METHOD, guidedMethod } from '@shared/data/creationMethods';
import { ROLE_TEMPLATE_KINDS } from '@shared/types/gamedata';
import type { StepProps } from './WizardShell';

/** #484: how the new character is created. The guided methods need the role templates of the imported rulebook. */
export function MethodPicker({ state, dispatch }: Pick<StepProps, 'state' | 'dispatch'>) {
  const { catalog, status, snapshotVersion } = useWizardCatalog();
  // Every kind: a book imported before #486 has no starting kits until it is re-extracted.
  const templates = ROLE_TEMPLATE_KINDS.every((kind) => catalog.roleTemplates.some((t) => t.kind === kind)) ? catalog.roleTemplates : [];
  const current = state.character.creation_method ?? DEFAULT_CREATION_METHOD;

  return (
    <fieldset>
      <legend className="text-sm font-medium text-text-muted mb-1">Creation method</legend>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {CREATION_METHODS.map((m) => {
          const disabled = guidedMethod(m.id) !== undefined && templates.length === 0;
          return (
            <label
              key={m.id}
              className={`flex flex-col gap-1 border p-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-neon-cyan ${
                current === m.id ? 'border-neon-cyan bg-neon-cyan/5' : 'border-border bg-surface'
              } ${disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
            >
              <span className="flex items-center gap-2 font-bold text-text">
                <input
                  type="radio"
                  name="creation-method"
                  value={m.id}
                  checked={current === m.id}
                  disabled={disabled}
                  onChange={() => dispatch({ type: 'SET_METHOD', method: m.id })}
                  className="accent-neon-cyan"
                />
                {m.label}
              </span>
              <span className="text-xs text-text-muted">{m.summary} (Core PDF p.{m.pages})</span>
            </label>
          );
        })}
      </div>
      {templates.length === 0 && (
        <div className="mt-2">
          <CatalogNotice
            availability={catalogAvailability(status, snapshotVersion, templates)}
            label="role templates"
            detail="Streetrat and Edgerunner need them; the Complete Package works without them."
          />
        </div>
      )}
    </fieldset>
  );
}
