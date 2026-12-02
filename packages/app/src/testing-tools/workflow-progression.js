import { workflowOccurrenceKey } from '../runtime/schemas/workflow-progression.js';

/**
 * Apply the admitted events in order and carry the evidence for every occurrence.
 * @param {import('../public.d.ts').ConversationWorkflow['progression']} previous
 * @param {import('../public.d.ts').WorkflowProgression['events']} events
 */
export function updateWorkflowProgression(previous, events) {
  const occurrences = new Map(previous?.map(entry => [workflowOccurrenceKey(entry), entry]));
  const seenEvents = new Set();
  let stepAdvanced = false;

  for (const event of events) {
    if (seenEvents.has(event.eventId)) continue;
    seenEvents.add(event.eventId);

    const key = workflowOccurrenceKey(event);
    const prior = occurrences.get(key);
    const next = {
      ...prior, workflowId: event.workflowId, occurrenceId: event.occurrenceId, status: event.status
    };
    if (prior?.stepStatus === 'completed' && !prior.completedStepIds?.includes(prior.stepId)) {
      next.completedStepIds = [...(prior.completedStepIds ?? []), prior.stepId];
    }

    if (event.stepId !== undefined) {
      const sameStep = event.stepId === prior?.stepId;
      if (!sameStep) {
        delete next.stepNumber;
        delete next.stepStatus;
      }
      next.stepId = event.stepId;
      if (event.stepStatus !== undefined) next.stepStatus = event.stepStatus;

      const furthest = prior?.furthestStepNumber ?? prior?.stepNumber;
      if (event.stepNumber !== undefined) {
        next.stepNumber = event.stepNumber;
        next.furthestStepNumber = Math.max(furthest ?? event.stepNumber, event.stepNumber);
        if (!sameStep && furthest !== undefined && event.stepNumber > furthest) stepAdvanced = true;
      } else if (furthest !== undefined) {
        next.furthestStepNumber = furthest;
      }

      if (event.stepStatus === 'completed' && !next.completedStepIds?.includes(event.stepId)) {
        next.completedStepIds = [...(next.completedStepIds ?? []), event.stepId];
        stepAdvanced = true;
      }
    }

    occurrences.set(key, next);
  }

  return {progression: [...occurrences.values()], stepAdvanced};
}
