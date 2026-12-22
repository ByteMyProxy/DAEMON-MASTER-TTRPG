import { useState, useReducer, useMemo, useCallback, useEffect } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, Shuffle, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { wizardReducer, initialWizardState, buildWizardStateFromCharacter, STEP_COUNT } from './wizardState';
import type { WizardState, WizardAction } from './wizardState';
import { blockingErrors, checkCompliance, severityTextClass } from './compliance';
import type { ComplianceWarning } from './compliance';
import { StepProgress } from './StepProgress';
import { randomizeStats, randomizeSkills } from './randomize';
import { mergeSkills } from './mergeSkills';
import { getSkills } from '@shared/data/GameDataLoader';
import { useCatalogStore } from '@/state/catalogStore';
import { StepBasics } from './StepBasics';
import { StepStats } from './StepStats';
import { StepSkills } from './StepSkills';
import { StepGearWeapons } from './StepGearWeapons';
import { StepArmor } from './StepArmor';
import { StepCyberware } from './StepCyberware';
import { StepReview } from './StepReview';
import { SourcebookFilter } from './SourcebookFilter';
import { PurchasedItems } from './PurchasedItems';
import { buildCharacter } from './buildCharacter';
import type { CyberpunkCharacter } from '@shared/types/character';

interface WizardShellProps {
  onComplete: (character: Partial<CyberpunkCharacter>) => void;
  onCancel: () => void;
  initialCharacter?: CyberpunkCharacter;
  editMode?: boolean;
}

export interface StepProps {
  state: WizardState;
  dispatch: React.Dispatch<WizardAction>;
  warnings: ComplianceWarning[];
}

const STEP_LABELS = ['Basics', 'Stats', 'Skills', 'Gear & Weapons', 'Armor', 'Cyberware', 'Review'];

function StepPlaceholder({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center py-20">
      <p className="text-text-muted">Step: {label} — coming in Phase 5</p>
    </div>
  );
}

export function WizardShell({ onComplete, onCancel, initialCharacter, editMode }: WizardShellProps) {
  const [state, dispatch] = useReducer(
    wizardReducer,
    initialCharacter ? buildWizardStateFromCharacter(initialCharacter) : initialWizardState
  );
  // snapshotVersion: compliance prices items from the catalog snapshot, so an import re-checks the same state.
  const snapshotVersion = useCatalogStore((s) => s.snapshotVersion);
  const warnings = useMemo(() => checkCompliance(state), [state, snapshotVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const [warningsOpen, setWarningsOpen] = useState(false);

  // Escape key blurs any focused input/textarea/select
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const el = document.activeElement;
        if (
          el instanceof HTMLInputElement ||
          el instanceof HTMLTextAreaElement ||
          el instanceof HTMLSelectElement
        ) {
          el.blur();
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleStepClick = useCallback(
    (step: number) => {
      dispatch({ type: 'SET_STEP', step });
    },
    []
  );

  const handleBack = useCallback(() => {
    dispatch({ type: 'SET_STEP', step: state.step - 1 });
  }, [state.step]);

  const handleNext = useCallback(() => {
    dispatch({ type: 'SET_STEP', step: state.step + 1 });
  }, [state.step]);

  const handleRandomizeStep = useCallback(() => {
    if (state.step === 1) {
      // Stats step
      const newStats = randomizeStats(state.character.stats ?? {}, state.locks);
      dispatch({ type: 'SET_CHARACTER', character: { stats: newStats } });
    } else if (state.step === 2) {
      // Skills step
      const newSkills = randomizeSkills(mergeSkills(getSkills(), state.character.skills ?? []), state.locks);
      dispatch({ type: 'SET_CHARACTER', character: { skills: newSkills } });
    }
  }, [state.step, state.character.stats, state.character.skills, state.locks]);

  const handleRandomizeAll = useCallback(() => {
    const newStats = randomizeStats(state.character.stats ?? {}, state.locks);
    const newSkills = randomizeSkills(mergeSkills(getSkills(), state.character.skills ?? []), state.locks);
    dispatch({ type: 'SET_CHARACTER', character: { stats: newStats, skills: newSkills } });
  }, [state.character.stats, state.character.skills, state.locks]);

  const handleClearStep = useCallback(() => {
    dispatch({ type: 'CLEAR_STEP', step: state.step });
  }, [state.step]);

  const handleFinish = useCallback(() => {
    // #473: a create-mode budget overrun is refused by the server too; Finish stays blocked and opens the panel.
    if (blockingErrors(warnings).length > 0) {
      setWarningsOpen(true);
      return;
    }
    const activeWarnings = warnings.filter((w) => w.severity === 'warning');
    if (activeWarnings.length > 0) {
      const msg = activeWarnings.map((w) => `\u2022 ${w.message}`).join('\n');
      if (!window.confirm(`${activeWarnings.length} compliance warning(s):\n\n${msg}\n\nCreate character anyway?`)) {
        return;
      }
    }
    onComplete(buildCharacter(state));
  }, [state, onComplete, warnings]);

  const isLastStep = state.step === STEP_COUNT - 1;
  const isFirstStep = state.step === 0;
  const errorCount = blockingErrors(warnings).length;
  const warningCount = warnings.filter((w) => w.severity === 'warning').length + errorCount;

  const stepProps: StepProps = { state, dispatch, warnings };
  const isPurchaseStep = state.step === 3 || state.step === 4 || state.step === 5;

  const renderStep = () => {
    if (state.editing && (state.step === 3 || state.step === 4 || state.step === 5)) {
      return <PurchasedItems state={state} step={state.step} />;
    }
    switch (state.step) {
      case 0: return <StepBasics {...stepProps} />;
      case 1: return <StepStats {...stepProps} />;
      case 2: return <StepSkills {...stepProps} />;
      case 3: return <StepGearWeapons {...stepProps} />;
      case 4: return <StepArmor {...stepProps} />;
      case 5: return <StepCyberware {...stepProps} />;
      case 6: return <StepReview {...stepProps} />;
      default: return <StepPlaceholder label={STEP_LABELS[state.step]} />;
    }
  };

  return (
    <div className="space-y-6">
      {/* Progress bar */}
      <StepProgress currentStep={state.step} onStepClick={handleStepClick} />

      {/* Toolbar */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={handleRandomizeAll}>
            <Shuffle className="w-4 h-4 mr-1" />
            Randomize Character
          </Button>
          {(state.step === 1 || state.step === 2) && (
            <Button variant="outline" size="sm" onClick={handleRandomizeStep}>
              <Shuffle className="w-4 h-4 mr-1" />
              Randomize {STEP_LABELS[state.step]}
            </Button>
          )}
          {state.step < STEP_COUNT - 1 && !(state.editing && isPurchaseStep) && (
            <Button variant="outline" size="sm" onClick={handleClearStep}>
              <RotateCcw className="w-4 h-4 mr-1" />
              Clear {STEP_LABELS[state.step]}
            </Button>
          )}
        </div>
        {warningCount > 0 && (
          <button
            onClick={() => setWarningsOpen(!warningsOpen)}
            className="flex items-center gap-1 text-sm text-yellow-400 hover:text-yellow-300 transition-colors"
          >
            <AlertTriangle className="w-4 h-4" />
            <Badge variant="outline" className="border-yellow-400 text-yellow-400">
              {warningCount}
            </Badge>
            {warningsOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        )}
      </div>

      {/* Compliance warnings panel */}
      {warningsOpen && warnings.length > 0 && (
        <div className="rounded-none border border-yellow-400/50 bg-yellow-400/5 p-3 space-y-1">
          {warnings.map((w, i) => (
            <div key={i} className="flex items-start gap-2 text-sm">
              <AlertTriangle className={`w-4 h-4 mt-0.5 flex-shrink-0 ${severityTextClass(w.severity)}`} />
              <span className={severityTextClass(w.severity)}>{w.message}</span>
            </div>
          ))}
        </div>
      )}

      {/* Step content */}
      <div className="min-h-[300px]">
        {isPurchaseStep && !state.editing && (
          <SourcebookFilter state={state} dispatch={dispatch} />
        )}
        {renderStep()}
      </div>

      {/* Navigation */}
      <div className="flex items-center justify-between border-t border-border pt-4">
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={handleBack}
            disabled={isFirstStep}
          >
            Back
          </Button>
          {isLastStep ? (
            <Button
              onClick={handleFinish}
              className="bg-neon-cyan text-void hover:bg-neon-cyan/80 font-bold"
            >
              {editMode ? 'Save Changes' : 'Create Character'}
              {errorCount > 0 && ` (${errorCount} blocking)`}
            </Button>
          ) : (
            <Button variant="outline" onClick={handleNext}>
              Next
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
