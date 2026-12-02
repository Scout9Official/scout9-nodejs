import { forward, instruct, reply } from '../../src/index.js';


describe('EventMacros', () => {
  describe('instruct', () => {
    beforeEach(() => instruct([]).toJSON(true));
    afterEach(() => instruct([]).toJSON(true));

    it.each([
      [['One', 'Two'], [{ instructions: 'One' }, { instructions: 'Two' }]],
      [[{ content: 'One', id: 'one', persist: true }],
        [{ instructions: { content: 'One', id: 'one', persist: true } }]],
      [['One', { content: 'Two', id: 'two', persist: false }, { content: 'Three' }, 'Four'],
        [{ instructions: 'One' }, { instructions: { content: 'Two', id: 'two', persist: false } },
          { instructions: { content: 'Three' } }, { instructions: 'Four' }]],
      [['One', 'One'], [{ instructions: 'One' }, { instructions: 'One' }]],
      [[], []]
    ])('emits each supplied array element once and in order: %p', (input, expected) => {
      const before = JSON.parse(JSON.stringify(input));
      expect(instruct(input).toJSON(true)).toEqual(expected);
      expect(input).toEqual(before);
    });

    it('keeps array and scalar calls ordered when chained, including persist:false', () => {
      expect(instruct(['One', 'Two']).instruct('Three', { id: 'three', persist: false }).toJSON(true))
        .toEqual([{ instructions: 'One' }, { instructions: 'Two' },
          { instructions: { content: 'Three', id: 'three', persist: false } }]);
    });
    it('should add an instruction to slots with options', () => {
      const slot = instruct('instruction', {id: '123', persist: true}).toJSON(true);
      expect(slot).toEqual([
        {
          instructions: {
            content: 'instruction',
            id: '123',
            persist: true
          }
        }
      ]);
    });

    it('should add a simple instruction to slots', () => {
      const slot = instruct('simple instruction').toJSON(true);
      expect(slot).toEqual([
        {
          instructions: 'simple instruction'
        }
      ]);
    });
  });

  it('followup continues to emit string instructions', () => {
    expect(instruct([]).followup('One', new Date(123000)).toJSON(true))
      .toEqual([{ followup: { scheduled: 123, instructions: 'One' } }]);
  });

  describe('forward', () => {
    it('should add a forward slot with options', () => {
      const slot = forward('message', {mode: 'immediately', to: 'test@example.com'}).toJSON(true);
      expect(slot).toEqual([
        {
          forward: {
            note: 'message',
            mode: 'immediately',
            to: 'test@example.com'
          },
          forwardNote: 'message'
        }
      ]);
    });

    it('rejects retired deferred forwarding', () => {
      expect(() => forward('message', {mode: 'after-reply'})).toThrow();
    });

    it('should add a simple forward slot', () => {
      const slot = forward('simple forward').toJSON(true);
      expect(slot).toEqual([
        {
          forward: true,
          forwardNote: 'simple forward'
        }
      ]);
    });
  });

  describe('reply', () => {
    it('should add a reply slot with scheduled date', () => {
      const scheduledDate = new Date();
      const slot = reply('message', {scheduled: scheduledDate}).toJSON(true);
      expect(slot).toEqual([
        {
          message: 'message',
          scheduled: parseInt((scheduledDate.getTime() / 1000).toFixed(0))
        }
      ]);
    });

    it('should add a reply slot with delay', () => {
      const slot = reply('message', {delay: 5}).toJSON(true);
      expect(slot).toEqual([
        {
          message: 'message',
          secondsDelay: 5
        }
      ]);
    });

    it('should throw an error for non-number delay', () => {
      expect(() => reply('message', {delay: '5'})).toThrow('.delay is not of type "number"');
    });

    it('should add a simple reply slot', () => {
      const slot = reply('simple reply').toJSON(true);
      expect(slot).toEqual([
        {
          message: 'simple reply'
        }
      ]);
    });
  });
});
