import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export const ONBOARDING_STORAGE_KEY = 'onboarding_tour_completed';
export const ONBOARDING_REPLAY_EVENT = 'onboarding:tour:replay';

export interface OnboardingStep {
  /** CSS selector for the element to highlight. */
  target: string;
  title: string;
  body: string;
  /** Preferred placement of the tooltip relative to the target. */
  placement?: 'top' | 'bottom' | 'left' | 'right';
}

export const DEFAULT_ONBOARDING_STEPS: OnboardingStep[] = [
  {
    target: '[data-tour="proposal-list"]',
    title: 'Proposals',
    body: 'Browse active and past proposals here. Each card shows the current tally and time remaining.',
    placement: 'bottom',
  },
  {
    target: '[data-tour="voting-weight"]',
    title: 'Voting weight',
    body: 'Your voting weight determines how much influence your vote carries. It grows as you hold and stake tokens.',
    placement: 'bottom',
  },
  {
    target: '[data-tour="wallet-connect"]',
    title: 'Connect your wallet',
    body: 'Connect a wallet to vote on proposals and track your voting weight. You can disconnect at any time.',
    placement: 'bottom',
  },
];

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface OnboardingTourProps {
  /** Steps to display. Defaults to the standard proposals / voting weight / wallet tour. */
  steps?: OnboardingStep[];
  /** Force the tour open regardless of the localStorage flag (useful for replay). */
  open?: boolean;
  /** Called when the tour is dismissed or completed. */
  onClose?: () => void;
  /** Called whenever the active step changes. */
  onStepChange?: (index: number) => void;
  /** Disable the automatic first-visit trigger. */
  disableAutoStart?: boolean;
}

const PADDING = 8;
const TOOLTIP_WIDTH = 320;
const TOOLTIP_GAP = 12;

function readCompletedFlag(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeCompletedFlag(): void {
  try {
    window.localStorage.setItem(ONBOARDING_STORAGE_KEY, 'true');
  } catch {
    // Storage may be unavailable (private mode, etc.) — ignore.
  }
}

export function resetOnboardingTour(): void {
  try {
    window.localStorage.removeItem(ONBOARDING_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function replayOnboardingTour(): void {
  resetOnboardingTour();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(ONBOARDING_REPLAY_EVENT));
  }
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handler = (event: MediaQueryListEvent) => setReduced(event.matches);
    setReduced(mql.matches);
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handler);
      return () => mql.removeEventListener('change', handler);
    }
    // Safari < 14 fallback
    mql.addListener(handler);
    return () => mql.removeListener(handler);
  }, []);

  return reduced;
}

function getTargetRect(selector: string): Rect | null {
  if (typeof document === 'undefined') return null;
  const el = document.querySelector(selector) as HTMLElement | null;
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return {
    top: rect.top,
    left: rect.left,
    width: rect.width,
    height: rect.height,
  };
}

function computeTooltipPosition(
  target: Rect,
  placement: OnboardingStep['placement'],
  viewportWidth: number,
  viewportHeight: number,
  tooltipHeight: number,
): { top: number; left: number } {
  let top = target.top + target.height + TOOLTIP_GAP;
  let left = target.left + target.width / 2 - TOOLTIP_WIDTH / 2;

  switch (placement) {
    case 'top':
      top = target.top - tooltipHeight - TOOLTIP_GAP;
      break;
    case 'left':
      top = target.top + target.height / 2 - tooltipHeight / 2;
      left = target.left - TOOLTIP_WIDTH - TOOLTIP_GAP;
      break;
    case 'right':
      top = target.top + target.height / 2 - tooltipHeight / 2;
      left = target.left + target.width + TOOLTIP_GAP;
      break;
    case 'bottom':
    default:
      break;
  }

  // Clamp within viewport.
  const margin = 12;
  left = Math.max(margin, Math.min(left, viewportWidth - TOOLTIP_WIDTH - margin));
  top = Math.max(margin, Math.min(top, viewportHeight - tooltipHeight - margin));

  return { top, left };
}

const OnboardingTour: React.FC<OnboardingTourProps> = ({
  steps = DEFAULT_ONBOARDING_STEPS,
  open,
  onClose,
  onStepChange,
  disableAutoStart = false,
}) => {
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [stepIndex, setStepIndex] = useState<number>(0);
  const [targetRect, setTargetRect] = useState<Rect | null>(null);
  const [tooltipHeight, setTooltipHeight] = useState<number>(160);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const prefersReducedMotion = usePrefersReducedMotion();

  const activeStep = steps[stepIndex];

  // First-visit auto start.
  useEffect(() => {
    if (disableAutoStart) return;
    if (open === true) return;
    if (readCompletedFlag()) return;
    if (steps.length === 0) return;
    setIsOpen(true);
    setStepIndex(0);
  }, [disableAutoStart, open, steps.length]);

  // External open control.
  useEffect(() => {
    if (open === undefined) return;
    if (open) {
      setStepIndex(0);
      setIsOpen(true);
    } else {
      setIsOpen(false);
    }
  }, [open]);

  // Replay event listener.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handler = () => {
      setStepIndex(0);
      setIsOpen(true);
    };
    window.addEventListener(ONBOARDING_REPLAY_EVENT, handler);
    return () => window.removeEventListener(ONBOARDING_REPLAY_EVENT, handler);
  }, []);

  const closeTour = useCallback(() => {
    setIsOpen(false);
    writeCompletedFlag();
    onClose?.();
  }, [onClose]);

  const goNext = useCallback(() => {
    setStepIndex((prev) => {
      if (prev >= steps.length - 1) {
        setIsOpen(false);
        writeCompletedFlag();
        onClose?.();
        return prev;
      }
      return prev + 1;
    });
  }, [steps.length, onClose]);

  const goPrev = useCallback(() => {
    setStepIndex((prev) => Math.max(0, prev - 1));
  }, []);

  // Notify step changes.
  useEffect(() => {
    if (isOpen) onStepChange?.(stepIndex);
  }, [isOpen, stepIndex, onStepChange]);

  // Measure target and tooltip, and keep in sync on scroll/resize.
  useEffect(() => {
    if (!isOpen || !activeStep) return;

    const update = () => {
      const rect = getTargetRect(activeStep.target);
      setTargetRect(rect);
      if (tooltipRef.current) {
        setTooltipHeight(tooltipRef.current.offsetHeight || 160);
      }
    };

    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [isOpen, activeStep]);

  // Scroll target into view when step changes.
  useEffect(() => {
    if (!isOpen || !activeStep) return;
    const el = document.querySelector(activeStep.target) as HTMLElement | null;
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'center',
        inline: 'nearest',
      });
    }
  }, [isOpen, activeStep, prefersReducedMotion]);

  // Keyboard handling.
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeTour();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        goNext();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        goPrev();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, closeTour, goNext, goPrev]);

  const tooltipPosition = useMemo(() => {
    if (!targetRect || typeof window === 'undefined') return null;
    return computeTooltipPosition(
      targetRect,
      activeStep?.placement,
      window.innerWidth,
      window.innerHeight,
      tooltipHeight,
    );
  }, [targetRect, activeStep?.placement, tooltipHeight]);

  if (!isOpen || !activeStep) return null;

  const isLast = stepIndex === steps.length - 1;
  const transitionStyle: React.CSSProperties = prefersReducedMotion
    ? {}
    : { transition: 'top 200ms ease, left 200ms ease, width 200ms ease, height 200ms ease' };

  return (
    <div
      className="onboarding-tour"
      role="dialog"
      aria-modal="false"
      aria-label="Onboarding tour"
      data-testid="onboarding-tour"
    >
      {/* Backdrop / spotlight */}
      {targetRect ? (
        <div
          className="onboarding-tour__spotlight"
          aria-hidden="true"
          style={{
            position: 'fixed',
            top: targetRect.top - PADDING,
            left: targetRect.left - PADDING,
            width: targetRect.width + PADDING * 2,
            height: targetRect.height + PADDING * 2,
            borderRadius: 8,
            boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.55)',
            pointerEvents: 'none',
            zIndex: 9998,
            ...transitionStyle,
          }}
        />
      ) : (
        <div
          className="onboarding-tour__backdrop"
          aria-hidden="true"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.55)',
            pointerEvents: 'none',
            zIndex: 9998,
          }}
        />
      )}

      {/* Tooltip */}
      <div
        ref={tooltipRef}
        className="onboarding-tour__tooltip"
        role="document"
        style={{
          position: 'fixed',
          top: tooltipPosition?.top ?? 24,
          left: tooltipPosition?.left ?? 24,
          width: TOOLTIP_WIDTH,
          maxWidth: 'calc(100vw - 24px)',
          background: '#ffffff',
          color: '#111827',
          borderRadius: 10,
          padding: 16,
          boxShadow: '0 10px 30px rgba(0, 0, 0, 0.25)',
          zIndex: 9999,
          ...transitionStyle,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 12, color: '#6b7280' }}>
            Step {stepIndex + 1} of {steps.length}
          </span>
          <button
            type="button"
            onClick={closeTour}
            aria-label="Dismiss tour"
            data-testid="onboarding-tour-dismiss"
            style={{
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              fontSize: 18,
              lineHeight: 1,
              color: '#6b7280',
              padding: 4,
            }}
          >
            ×
          </button>
        </div>

        <h3 style={{ margin: '8px 0 4px', fontSize: 16, fontWeight: 600 }}>{activeStep.title}</h3>
        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: '#374151' }}>{activeStep.body}</p>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: 16,
          }}
        >
          <button
            type="button"
            onClick={closeTour}
            data-testid="onboarding-tour-skip"
            style={{
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              fontSize: 13,
              color: '#6b7280',
              padding: '6px 8px',
            }}
          >
            Skip tour
          </button>

          <div style={{ display: 'flex', gap: 8 }}>
            {stepIndex > 0 && (
              <button
                type="button"
                onClick={goPrev}
                data-testid="onboarding-tour-prev"
                style={{
                  background: '#f3f4f6',
                  border: 'none',
                  borderRadius: 6,
                  cursor: 'pointer',
                  fontSize: 13,
                  color: '#111827',
                  padding: '6px 12px',
                }}
              >
                Back
              </button>
            )}
            <button
              type="button"
              onClick={goNext}
              data-testid="onboarding-tour-next"
              style={{
                background: '#2563eb',
                border: 'none',
                borderRadius: 6,
                cursor: 'pointer',
                fontSize: 13,
                color: '#ffffff',
                padding: '6px 12px',
              }}
            >
              {isLast ? 'Finish' : 'Next'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default OnboardingTour;