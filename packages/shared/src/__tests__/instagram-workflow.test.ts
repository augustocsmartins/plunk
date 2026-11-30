import {describe, expect, it} from 'vitest';

import {
  getInstagramMessageTrigger,
  InstagramWorkflowSchemas,
  WorkflowSchemas,
  WorkflowStepConfigSchemas,
} from '../schemas/index.js';

const socialAccountId = '44b40517-53e6-425d-9f37-510a38715eef';
const mediaId = '17841400000001234';
const match = {mode: 'WHOLE_WORD', keywords: ['LINK']};
const trigger = {socialAccountId, sources: ['COMMENT'], commentScope: {type: 'POST', mediaId}, match};
const link = {label: 'Abrir', url: 'https://example.com/link'};

describe('Instagram workflow schemas', () => {
  it.each([
    trigger,
    {...trigger, commentScope: {type: 'ANY'}, match: {mode: 'PARTIAL', keywords: ['link']}},
    {...trigger, sources: ['COMMENT', 'DM', 'STORY_REPLY'], commentScope: {type: 'NEXT_REEL'}},
    {socialAccountId, sources: ['DM'], match},
    {socialAccountId, sources: ['STORY_REPLY'], match: {mode: 'ANY_TEXT'}},
    {socialAccountId, sources: ['DM', 'STORY_REPLY'], match},
  ])('accepts Instagram trigger configuration %j', config => {
    expect(InstagramWorkflowSchemas.trigger.safeParse(config).success).toBe(true);
    expect(WorkflowSchemas.update.safeParse({triggerType: 'INSTAGRAM', triggerConfig: config}).success).toBe(true);
  });

  it.each([
    {eventName: 'email.opened'},
    {...trigger, sources: ['WHATSAPP']},
    {...trigger, sources: ['COMMENT', 'COMMENT']},
    {...trigger, commentScope: undefined},
    {...trigger, commentScope: {type: 'POST'}},
    {...trigger, sources: ['DM']},
    {...trigger, match: {mode: 'WHOLE_WORD', keywords: Array(11).fill('link')}},
    {...trigger, match: {mode: 'PARTIAL', keywords: ['x'.repeat(51)]}},
    {...trigger, match: {mode: 'PARTIAL', keywords: [' ']}},
  ])('rejects incompatible or out-of-range trigger configuration %j', config => {
    expect(InstagramWorkflowSchemas.trigger.safeParse(config).success).toBe(false);
  });

  it('classifies a Story reply once and gives it the same event key as a DM with the same mid', () => {
    const mid = 'm_123';
    const dm = getInstagramMessageTrigger({mid, reply_to: {mid: 'm_previous'}});
    const story = getInstagramMessageTrigger({mid, reply_to: {story: {id: mediaId}}});
    expect(dm).toEqual({source: 'DM', sourceEventKey: 'message:m_123'});
    expect(story).toEqual({source: 'STORY_REPLY', sourceEventKey: dm.sourceEventKey});
    expect(getInstagramMessageTrigger({mid, reply_to: {story: {url: 'https://example.com/story'}}}).source).toBe(
      'STORY_REPLY',
    );
  });

  it('validates native Instagram steps through the generic add and insert schemas', () => {
    const step = {
      type: 'INSTAGRAM_DM',
      name: 'Send link',
      position: {x: 0, y: 0},
      config: {text: 'Here', links: [link]},
    };
    expect(WorkflowSchemas.addStep.safeParse(step).success).toBe(true);
    expect(WorkflowSchemas.insertStep.safeParse(step).success).toBe(true);
    const wrongChannel = {...step, config: {message: 'Hi', recipient: {type: 'CONTACT'}}};
    expect(WorkflowSchemas.addStep.safeParse(wrongChannel).success).toBe(false);
    expect(WorkflowSchemas.insertStep.safeParse(wrongChannel).success).toBe(false);
    expect(WorkflowSchemas.update.safeParse({triggerType: 'EVENT', triggerConfig: {eventName: 'any'}}).success).toBe(
      true,
    );
  });

  it('limits a public reply to ten nonblank variations of up to 1000 characters', () => {
    const {publicReply} = InstagramWorkflowSchemas;
    expect(publicReply.safeParse({variations: Array(10).fill('x'.repeat(1000))}).success).toBe(true);
    expect(publicReply.safeParse({variations: Array(11).fill('reply')}).success).toBe(false);
    expect(publicReply.safeParse({variations: ['x'.repeat(1001)]}).success).toBe(false);
  });

  it('requires HTTP(S) and enforces link, button and template limits', () => {
    const {dm, followGate} = InstagramWorkflowSchemas;
    expect(dm.safeParse({text: 'x'.repeat(1000)}).success).toBe(true);
    expect(dm.safeParse({text: 'x'.repeat(1001)}).success).toBe(false);
    expect(dm.safeParse({text: 'x'.repeat(640), links: [link, link]}).success).toBe(true);
    expect(dm.safeParse({text: 'x'.repeat(641), links: [link]}).success).toBe(false);
    expect(dm.safeParse({text: 'Hi', links: [link, link, link]}).success).toBe(false);
    expect(dm.safeParse({text: 'Hi', links: [{url: link.url}]}).success).toBe(false);
    expect(dm.safeParse({text: 'Hi', links: [{...link, url: 'invalid'}]}).success).toBe(false);
    expect(dm.safeParse({text: 'Hi', links: [{...link, url: 'javascript:alert(1)'}]}).success).toBe(false);
    expect(dm.safeParse({text: 'Hi', button: {label: 'x'.repeat(21)}}).success).toBe(false);
    expect(dm.safeParse({text: 'Hi', button: {label: 'Open'}, links: [link]}).success).toBe(false);
    expect(followGate.safeParse({text: 'Follow me', button: {label: 'x'.repeat(20)}}).success).toBe(true);
    expect(followGate.safeParse({text: 'Follow me', button: {label: ' '}}).success).toBe(false);
    expect(followGate.safeParse({text: 'x'.repeat(641), button: {label: 'Followed'}}).success).toBe(false);
  });

  it('validates an Instagram WAIT_FOR_EVENT and a follow-up DELAY without altering legacy schemas', () => {
    const {waitForEvent, followUpDelay} = InstagramWorkflowSchemas;
    expect(waitForEvent.safeParse({scope: 'instagram', eventName: 'instagram.postback', timeout: 0}).success).toBe(
      true,
    );
    expect(waitForEvent.safeParse({scope: 'contact', eventName: 'email.opened'}).success).toBe(false);
    expect(
      WorkflowStepConfigSchemas.waitForEvent.safeParse({scope: 'execution', eventName: 'email.opened'}).success,
    ).toBe(true);
    for (const amount of [0, 1440, -1, 1441, 0.5]) {
      expect(followUpDelay.safeParse({mode: 'duration', amount, unit: 'minutes'}).success).toBe(
        amount === 0 || amount === 1440,
      );
    }
    expect(WorkflowStepConfigSchemas.delay.safeParse({amount: 0, unit: 'minutes'}).success).toBe(false);
  });
});
