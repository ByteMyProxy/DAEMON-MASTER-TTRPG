import { Check } from 'lucide-react';

const STEP_LABELS = ['Basics', 'Stats', 'Skills', 'Gear & Weapons', 'Armor', 'Cyberware', 'Review'];

interface StepProgressProps {
  currentStep: number; // 0-indexed
  onStepClick: (step: number) => void;
}

export function StepProgress({ currentStep, onStepClick }: StepProgressProps) {
  return (
    <div className="w-full">
      <div className="flex items-center justify-between">
        {STEP_LABELS.map((label, index) => {
          const isCompleted = index < currentStep;
          const isCurrent = index === currentStep;
          const isUpcoming = index > currentStep;

          return (
            <div key={index} className="flex items-center flex-1">
              <div className="flex flex-col items-center flex-shrink-0">
                <button
                  onClick={() => onStepClick(index)}
                  className={`
                    w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold
                    transition-all duration-200 cursor-pointer hover:scale-110
                    ${isCompleted ? 'bg-neon-green text-void' : ''}
                    ${isCurrent ? 'bg-neon-cyan text-void animate-pulse' : ''}
                    ${isUpcoming ? 'bg-surface text-text-muted hover:opacity-80' : ''}
                  `}
                >
                  {isCompleted ? <Check className="w-4 h-4" /> : index + 1}
                </button>
                <span className={`
                  text-xs mt-1 text-center hidden md:block
                  ${isCurrent ? 'text-neon-cyan font-semibold' : ''}
                  ${isCompleted ? 'text-neon-green' : ''}
                  ${isUpcoming ? 'text-text-muted' : ''}
                `}>
                  {label}
                </span>
              </div>

              {index < STEP_LABELS.length - 1 && (
                <div
                  className={`
                    h-0.5 flex-1 mx-2
                    transition-all duration-300
                    ${index < currentStep ? 'bg-neon-green' : ''}
                    ${index === currentStep - 1 ? 'bg-neon-cyan' : ''}
                    ${index >= currentStep ? 'bg-border' : ''}
                  `}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
