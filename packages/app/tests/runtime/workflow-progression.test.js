import { WorkflowResponseSchema, RuntimeWorkflowResponseSchema, toPublicWorkflowResponse } from '../../src/schemas.js';
import { reply } from '../../src/runtime/macros/event.js';

const started = {eventId: 'event-1', occurrenceId: 'occurrence-1', workflowId: 'rental', status: 'started'};
const progress = events => ({progression: {events}});

test('round trips mixed and report-only responses with step failure separate from outcome', () => {
  const mixed = [{message:'Reply'}, progress([started,
    {...started,eventId:'event-2',status:'in_progress',stepId:'availability',stepStatus:'failed',percentComplete:50},
    {...started,eventId:'event-3',occurrenceId:'occurrence-2'},
    {...started,eventId:'event-4',status:'failed',failureCode:'declined',failureReason:''}
  ]), {instructions:'Ordinary slot'}];
  expect(WorkflowResponseSchema.parse(JSON.parse(JSON.stringify(mixed)))).toEqual(mixed);
  expect(RuntimeWorkflowResponseSchema.parse(mixed[1])).toEqual(mixed[1]);
  expect(WorkflowResponseSchema.parse({message:'Legacy'})).toEqual({message:'Legacy'});
  expect(toPublicWorkflowResponse([{...mixed[1],message:'Reply'}, mixed[2]])).toEqual([mixed[0], mixed[2]]);
});

test.each([
  [], [{...started, eventId: ''}], [{...started, eventId: '😀'.repeat(129)}], [{...started, extra: true}],
  [{...started, status: 'unknown'}], [{...started, stepStatus: 'failed'}],
  [{...started, stepId:'check',stepNumber: Number.MAX_SAFE_INTEGER + 1}],
  [{...started, stepId:'check',stepCount: 1.1}], [{...started,percentComplete:100.1}],
  [{...started,percentComplete:Infinity}], [{...started,failureCode:'not-terminal'}],
  [{...started,status:'failed',failureReason:'x'.repeat(513)}]
].map(value => [value]))('rejects malformed progression events %#', events => {
  expect(WorkflowResponseSchema.safeParse(progress(events)).success).toBe(false);
});

test('enforces one top-level report and rejects reports in deferred branches', () => {
  const report = progress([started]);
  expect(WorkflowResponseSchema.safeParse([report, report]).success).toBe(false);
  expect(RuntimeWorkflowResponseSchema.safeParse([report, report]).success).toBe(false);
  expect(WorkflowResponseSchema.safeParse({anticipate:[{keywords:['yes'], ...report}]}).success).toBe(false);
  expect(() => reply('Ordinary').anticipate('Does this work?', report, {})).toThrow();
  expect(WorkflowResponseSchema.safeParse(progress([{...started,eventId:'😀'.repeat(128),
    stepId:'check',stepNumber:Number.MAX_SAFE_INTEGER,percentComplete:0}])).success).toBe(true);
});
