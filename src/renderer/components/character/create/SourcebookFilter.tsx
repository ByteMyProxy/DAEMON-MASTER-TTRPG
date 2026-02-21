import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useSourcebookStore } from '@/state/sourcebookStore';
import type { WizardState, WizardAction } from './wizardState';

interface SourcebookFilterProps {
  state: WizardState;
  dispatch: React.Dispatch<WizardAction>;
}

export function SourcebookFilter({ state, dispatch }: SourcebookFilterProps) {
  const { sourcebooks } = useSourcebookStore();
  const enabledSourcebooks = sourcebooks.filter(
    (sb) => sb.enabled && sb.status === 'ready' && sb.source_name
  );

  if (enabledSourcebooks.length === 0) return null;

  return (
    <div className="flex items-center gap-2 pb-3">
      <span className="text-xs text-text-muted whitespace-nowrap">Filter by sourcebook:</span>
      <Select
        value={state.sourcebookFilter}
        onValueChange={(val) => dispatch({ type: 'SET_SOURCEBOOK_FILTER', filter: val })}
      >
        <SelectTrigger className="h-7 text-xs w-48">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All Sourcebooks</SelectItem>
          {enabledSourcebooks.map((sb) => (
            <SelectItem key={sb.id} value={sb.source_name!}>
              {sb.source_name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
