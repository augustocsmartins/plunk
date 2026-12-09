import {cleanup, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useState} from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {EmailAiTools} from '../EmailAiTools';

const mocks = vi.hoisted(() => ({fetch: vi.fn(), ai: true}));
vi.mock('../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../lib/contexts/ActiveWorkspaceProvider', () => ({useActiveWorkspace: () => ({activeWorkspace: {id: 'studio'}})}));
vi.mock('../../lib/hooks/useConfig', () => ({useConfig: () => ({data: {features: {ai: {enabled: mocks.ai}}}})}));
afterEach(() => {
  mocks.ai = true;
  mocks.fetch.mockReset();
  cleanup();
});

function Harness({name = 'Spring sale', subject = '', body = '', htmlMode}: {name?: string; subject?: string; body?: string; htmlMode?: boolean}) {
  const [currentSubject, setSubject] = useState(subject);
  const [currentBody, setBody] = useState(body);
  return (
    <>
      <EmailAiTools name={name} subject={currentSubject} body={currentBody} htmlMode={htmlMode} onSubject={setSubject} onBody={setBody} />
      <output data-testid="subject">{currentSubject}</output>
      <output data-testid="body">{currentBody}</output>
      <button type="button" onClick={() => setBody(`${currentBody}<p><a href="https://new.example.com">new</a></p>`)}>add link</button>
    </>
  );
}
const answer = (...suggestions: string[]) => mocks.fetch.mockResolvedValueOnce({success: true, data: {suggestions}});

// Written from scratch (stage 6, H1): subject, body and variations, in the create and edit forms of campaigns and templates.
describe('EmailAiTools', () => {
  it('shows nothing without an AI key', () => {
    mocks.ai = false;
    render(<Harness />);
    expect(screen.queryByRole('button', {name: /Suggest|Draft/})).toBeNull();
  });

  it('suggests subjects from the name and applies only the one picked', async () => {
    answer('Spring is here', 'Fresh deals');
    render(<Harness subject="Old" />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: 'Suggest subjects'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/ai/email', {task: 'subject', brief: 'Spring sale', locale: 'en'});
    expect(screen.getByTestId('subject').textContent).toBe('Old');
    await user.click((await screen.findAllByRole('button', {name: 'Use'}))[1]!);
    expect(screen.getByTestId('subject').textContent).toBe('Fresh deals');
  });

  it('drafts a body after the existing one, as paragraphs', async () => {
    answer('Hello {{firstName}},\n\nOur sale starts <today>.');
    render(<Harness body="<p>Intro</p>" />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: 'Draft body'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/ai/email', {task: 'body', brief: 'Spring sale', locale: 'en'});
    await user.click(await screen.findByRole('button', {name: 'Use'}));
    expect(screen.getByTestId('body').textContent).toBe('<p>Intro</p><p>Hello {{firstName}},</p><p>Our sale starts &lt;today&gt;.</p>');
  });

  it('sends the body as text for variations and replaces the body with the pick', async () => {
    answer('Short version', 'Other version');
    render(<Harness body="<p>Hello there</p><p>Big sale</p>" />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: 'Suggest body variations'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/ai/email', {task: 'variations', current_content: 'Hello there\n\nBig sale', locale: 'en'});
    await user.click((await screen.findAllByRole('button', {name: 'Use'}))[0]!);
    expect(screen.getByTestId('body').textContent).toBe('<p>Short version</p>');
  });

  it('keeps link destinations local and puts working links back into the picked variation', async () => {
    answer('Check [<our offer>]([[L1]]), or [unsubscribe]([[L2]])');
    const body = '<p>Read <a href="https://shop.example.com/p?id=7&amp;t=1">our offer</a> or <a href="{{unsubscribeUrl}}">unsubscribe</a></p>';
    render(<Harness body={body} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: 'Suggest body variations'}));
    const sent = JSON.stringify(mocks.fetch.mock.calls[0]);
    expect(sent).toContain('Read [our offer]([[L1]]) or [unsubscribe]([[L2]])');
    expect(sent).not.toMatch(/shop\.example|unsubscribeUrl/);
    await user.click(await screen.findByRole('button', {name: 'Use'}));

    const html = screen.getByTestId('body').textContent!;
    expect(html).toContain('<a href="https://shop.example.com/p?id=7&amp;t=1">&lt;our offer&gt;</a>');
    expect(html).toContain('<a href="{{unsubscribeUrl}}">unsubscribe</a>');
    expect(html).not.toContain('[[L');
  });

  it('keeps a link label that has its own brackets: "Read [the FAQ]" stays one working link', async () => {
    answer('See [Read [the FAQ]]([[L1]]) and [a [b [c]]]([[L2]]) or [x] ([[L1]])');
    const body = '<p><a href="https://shop.example.com/faq">Read [the FAQ]</a> <a href="https://shop.example.com/d">a [b [c]]</a></p>';
    render(<Harness body={body} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: 'Suggest body variations'}));
    expect(JSON.stringify(mocks.fetch.mock.calls[0])).toContain('[Read [the FAQ]]([[L1]])');
    await user.click(await screen.findByRole('button', {name: 'Use'}));
    const html = screen.getByTestId('body').textContent!;
    expect(html).toContain('<a href="https://shop.example.com/faq">Read [the FAQ]</a>');
    expect(html).toContain('<a href="https://shop.example.com/d">a [b [c]]</a>');
    expect(html).not.toContain(']([[L');
  });

  it('disables the body variations above the 10,000 characters the server takes, and says why', async () => {
    render(<Harness body={`<p>${'x'.repeat(10_001)}</p>`} />);
    expect((screen.getByRole('button', {name: 'Suggest body variations'}) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('The body is longer than 10000 characters, the most the AI takes. Shorten it to ask for variations.')).toBeTruthy();
    cleanup();
    render(<Harness body={`<p>${'x'.repeat(10_000)}</p>`} />);
    expect((screen.getByRole('button', {name: 'Suggest body variations'}) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(/longer than 10000 characters/)).toBeNull();
  });

  const LINKED = '<p>Read <a href="https://shop.example.com/p">our offer</a> or <a href="{{unsubscribeUrl}}">unsubscribe</a></p>';

  it('does not apply a variation that dropped a link: Use is disabled with an explanation and the body is kept', async () => {
    answer('Check [our offer]([[L1]]) now');
    render(<Harness body={LINKED} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: 'Suggest body variations'}));
    const use = await screen.findByRole('button', {name: 'Use'}) as HTMLButtonElement;
    expect(use.disabled).toBe(true);
    expect(screen.getByText('This variation dropped a link of the body. Suggest again.')).toBeTruthy();
    await user.click(use);
    expect(screen.getByTestId('body').textContent).toBe(LINKED);
  });

  it('does not bind labels to the wrong destination when the links changed while a suggestion was pending', async () => {
    answer('Check [our offer]([[L1]]) or [unsubscribe]([[L2]])');
    render(<Harness body={LINKED} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: 'Suggest body variations'}));
    await screen.findByRole('button', {name: 'Use'});
    await user.click(screen.getByRole('button', {name: 'add link'}));
    expect((screen.getByRole('button', {name: 'Use'}) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('The links of the body changed after this suggestion. Suggest again.')).toBeTruthy();
  });

  const EXPLAIN_RICH = 'This body has images, buttons, tables or other formatting that a suggestion would flatten into plain paragraphs. Edit it by hand, or suggest again on a plain-text body.';
  const EXPLAIN_HTML = 'The editor is in HTML mode: a suggestion would replace your HTML with plain paragraphs. Edit the HTML by hand.';
  const EXPLAIN_DOCUMENT = 'The body is a full HTML document: a drafted body cannot be added after it. Edit the HTML by hand.';

  it.each([
    ['an image', '<p>Hello</p><p><img src="https://cdn.example.com/hero.png" alt="Hero"></p><p>Big sale</p>'],
    ['a table', '<table><tr><td>Plan</td><td>Price</td></tr></table><p>Big sale</p>'],
    ['bold text and a list', '<p>Hello <strong>there</strong></p><ul><li>One</li></ul>'],
    ['a heading', '<h1>Spring sale</h1><p>Big sale</p>'],
  ])('keeps a body with %s: Use on a variation is disabled with an explanation and nothing is replaced', async (_label, body) => {
    answer('Short version');
    render(<Harness body={body} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: 'Suggest body variations'}));
    const use = await screen.findByRole('button', {name: 'Use'}) as HTMLButtonElement;
    expect(use.disabled).toBe(true);
    expect(screen.getByText(EXPLAIN_RICH)).toBeTruthy();
    await user.click(use);
    expect(screen.getByTestId('body').textContent).toBe(body);
  });

  it('keeps the body when the editor is in HTML mode, even if the markup is simple', async () => {
    answer('Short version');
    render(<Harness body="<p>Hello</p>" htmlMode />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: 'Suggest body variations'}));
    expect((await screen.findByRole('button', {name: 'Use'}) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(EXPLAIN_HTML)).toBeTruthy();
    expect(screen.getByTestId('body').textContent).toBe('<p>Hello</p>');
  });

  it('still applies a variation to a body of plain paragraphs, line breaks and links', async () => {
    answer('Short version');
    render(<Harness body={'<p>Hello<br>there <a href="https://shop.example.com">shop</a> {{firstName}}</p>'} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: 'Suggest body variations'}));
    const use = await screen.findAllByRole('button', {name: 'Use'}) as HTMLButtonElement[];
    expect(use[0]!.disabled).toBe(true); // dropped the link, but not because of the markup
    expect(screen.queryByText(EXPLAIN_RICH)).toBeNull();
  });

  it('does not draft a body after a full HTML document', async () => {
    answer('Hello {{firstName}}');
    const document = '<!DOCTYPE html><html><head><style>p{color:red}</style></head><body><p>Intro</p></body></html>';
    render(<Harness body={document} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: 'Draft body'}));
    const use = await screen.findByRole('button', {name: 'Use'}) as HTMLButtonElement;
    expect(use.disabled).toBe(true);
    expect(screen.getByText(EXPLAIN_DOCUMENT)).toBeTruthy();
    await user.click(use);
    expect(screen.getByTestId('body').textContent).toBe(document);
  });

  it('disables each action that has nothing to work from', () => {
    render(<Harness name="" subject="" body="" />);
    for (const label of ['Suggest subjects', 'Draft body', 'Suggest body variations']) expect((screen.getByRole('button', {name: label}) as HTMLButtonElement).disabled).toBe(true);
  });
});
