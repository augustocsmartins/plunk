import {describe, expect, it} from 'vitest';

import {redactPersonalData} from '../PersonalData.js';

// Liquid regions are tokenized: delimiters, operators, variable names and numbers outside string literals are kept byte for
// byte, and only the inside of a quoted literal gets the same identifier masking as plain text.
const CASES: Array<[string, string, string]> = [
  ['a URL literal with %20 keeps its quote and tag delimiter', '{% assign landing_url = "https://shop.example.com/search?q=summer%20sale"%}', '{% assign landing_url = "[link]"%}'],
  ['a numeric comparison threshold is syntax', '{% if data.score > 1000000 %}VIP{% endif %}', '{% if data.score > 1000000 %}VIP{% endif %}'],
  ['a phone literal is masked, syntax intact', '{% assign support = "+55 41 99999-8888" %}Call us', '{% assign support = "[number]" %}Call us'],
  ['a reset URL with a token is masked, syntax intact', '{{ "https://app.example.com/reset?token=abc123" | append: data.id }}', '{{ "[link]" | append: data.id }}'],
  ['an e-mail in a literal is masked', '{{ "ana@example.com" | default: contact.email }} and {{data.firstName}}', '{{ "[email]" | default: contact.email }} and {{data.firstName}}'],
  ['single-quoted literals are masked too', "{% if contact.email == 'maria.silva@example.com' %}x{% endif %}", "{% if contact.email == '[email]' %}x{% endif %}"],
  ['a CPF and a social URL in literals', '{% assign doc = "123.456.789-09" %}{{ "https://instagram.com/jane.doe" }}', '{% assign doc = "[number]" %}{{ "[link]" }}'],
  ['a delimiter inside a literal does not end the tag', '{% assign s = "50%} off" %}{{ "a }} b" | upcase }}', '{% assign s = "50%} off" %}{{ "a }} b" | upcase }}'],
  ['a URL with a query in an output literal', '{{ "https://shop.example.com/p?id=7&x=1" | default: url }}', '{{ "[link]" | default: url }}'],
  ['a year-month literal and filters are kept', '{{ data.plan | append: "-2024-01" }} {{- data.x -}}', '{{ data.plan | append: "-2024-01" }} {{- data.x -}}'],
  ['plain text around Liquid keeps current behaviour', 'Hi Maria, write to maria@example.com {{ data.total | times: 100 }}', 'Hi {{firstName}}, write to [email] {{ data.total | times: 100 }}'],
  ['an unterminated literal inside a closed tag is masked to the tag end', '{% if x == "+55 41 99999-8888 %}y', '{% if x == "[number] %}y'],
  ['an unclosed output is plain text', 'Hi Maria {{ "ana@example.com"', 'Hi {{firstName}} {{ "[email]"'],
];

// Brands, products, places and events typed in a brief are not personal data: they stay as written (final review I-1). Only a name
// right after a greeting or an honorific is masked.
describe('redactPersonalData keeps brands, products, places and events', () => {
  it.each([
    'Welcome to Acme',
    'Promote our Black Friday discount of 30%',
    'Invite customers to Summer Festival on Saturday',
    'Our new Galaxy Phone arrives at São Paulo store',
    'Thanks for coming to the Open House',
    'Fale com a Loja Centro sobre o Dia das Mães',
    'Message from Plunk Cloud about Spring Sale',
  ])('%s', input => {
    expect(redactPersonalData(input)).toBe(input);
    expect(redactPersonalData(input)).not.toMatch(/\[name\]/);
  });

  it.each([
    ['Hi Maria Silva, your order shipped', 'Hi {{firstName}}, your order shipped'],
    ['Dear Mr. John Smith', 'Dear {{firstName}}'],
    ['Olá João, tudo bem?', 'Olá {{firstName}}, tudo bem?'],
    ['Please call Dr Jane Roe tomorrow', 'Please call Dr [name] tomorrow'],
  ])('still masks a name after a greeting or honorific: %s', (input, expected) => {
    expect(redactPersonalData(input)).toBe(expected);
  });
});

describe('redactPersonalData inside Liquid', () => {
  it.each(CASES)('%s', (_label, input, expected) => {
    expect(redactPersonalData(input)).toBe(expected);
  });

  it.each([
    ['tag-like text inside raw does not leak a later literal', '{% raw %}{{ "it\'s {% endraw %}{% assign p = "+55 41 99999-8888" %}', '{% raw %}{{ "it\'s {% endraw %}{% assign p = "[number]" %}'],
    ['tag-like text inside raw does not leak later plain text', '{% raw %}{{ a " }}{% endraw %} Call +55 41 99999-8888 now', '{% raw %}{{ a " }}{% endraw %} Call [number] now'],
    ['an apostrophe inside raw does not pair with one in later prose', "{% raw %}{{ it's }}{% endraw %} Don't call +55 41 99999-8888 now {{ x }}", "{% raw %}{{ it's }}{% endraw %} Don't call [number] now {{ x }}"],
    ['an apostrophe inside raw does not leak a later assign literal', "{% raw %}{{ it's }}{% endraw %} Don't {% assign p = '+55 41 99999-8888' %}", "{% raw %}{{ it's }}{% endraw %} Don't {% assign p = '[number]' %}"],
    ['raw content is scrubbed as plain text, delimiters kept', '{%- raw -%}{{ "ana@example.com" }}{%- endraw -%}', '{%- raw -%}{{ "[email]" }}{%- endraw -%}'],
    ['an unclosed raw block scrubs the rest as plain text', '{% raw %}{{ x " }} +55 41 99999-8888', '{% raw %}{{ x " }} [number]'],
  ])('%s', (_label, input, expected) => {
    expect(redactPersonalData(input)).toBe(expected);
  });

  it('scans in linear time when every closer is quoted (no rescan from each opener)', () => {
    const quotedClosers = (length: number): string => '{{ "}}" '.repeat(Math.ceil(length / 8)).slice(0, length);
    const time = (input: string): number => {
      const started = performance.now();
      for (let run = 0; run < 3; run++) redactPersonalData(input);
      return performance.now() - started;
    };
    time(quotedClosers(1_000));
    const small = time(quotedClosers(1_000));
    const large = time(quotedClosers(200_000));
    // Linear work is ~200x the small input; the old quadratic scan was ~40,000x (about 38 s here). Bounds are generous for CI noise.
    expect(large).toBeLessThan(Math.max(small, 1) * 5_000);
    expect(large).toBeLessThan(10_000);
  });

  it('masks a six-digit code that only looks like a year-month, and keeps real year-months', () => {
    expect(redactPersonalData('Your code is 8482-72 today')).toBe('Your code is [number] today');
    expect(redactPersonalData('code 1234-56 and 2024-13 and 2024-00')).toBe('code [number] and [number] and [number]');
    expect(redactPersonalData('Plan 2024-01 renews 1999-12 and 2031-07-09')).toBe('Plan 2024-01 renews 1999-12 and 2031-07-09');
  });

  it('finds e-mails in linear time on long alphabetic runs (no rescan from every letter)', () => {
    const started = performance.now();
    redactPersonalData('a'.repeat(50_000));
    redactPersonalData(`${'a'.repeat(25_000)}@${'b'.repeat(25_000)}`);
    // The quadratic local-part scan took ~165 ms for 10,000 letters (about a minute here); linear work is milliseconds.
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(redactPersonalData('write to ana.silva@example.com now')).toBe('write to [email] now');
  });

  it('survives pathological unbalanced input quickly', () => {
    const inputs = ['{{ "'.repeat(20000), '{%'.repeat(20000) + ' "x', '{{ " }}'.repeat(5000), '}}%}{{{%"\'"'.repeat(5000)];
    const started = Date.now();
    for (const input of inputs) expect(typeof redactPersonalData(input)).toBe('string');
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('redactPersonalData outside Liquid (existing expectations)', () => {
  it('replaces e-mails, phones, handles and the name after a greeting, and keeps template variables', () => {
    const out = redactPersonalData('Hi Maria, write to maria.silva@example.com or +55 41 99999-8888 or @maria_s. Hello {{firstName}}, order 2024-01-15 ships.');
    expect(out).not.toMatch(/Maria|example\.com|99999|maria_s/);
    expect(out).toContain('[email]');
    expect(out).toContain('[number]');
    expect(out).toContain('[handle]');
    expect(out).toContain('Hi {{firstName}}');
    expect(out).toContain('Hello {{firstName}}');
    expect(out).toContain('2024-01-15');
  });

  it.each([
    'Hi Maria Silva, about your order',
    'Dr. Maria Silva ordered twice; her CPF is 123.456.789-09',
    'Card 4111 1111 1111 1111 and IP 192.168.0.1 on file',
    'See https://instagram.com/jane.doe and https://shop.example.com/o?token=abc123&email=x',
    'Tell Dr. Ana Costa that Mr. Carlos Souza replied',
  ])('masks identifiers in prose: %s', text => {
    expect(redactPersonalData(text)).not.toMatch(/Maria|Silva|Ana Costa|Carlos|Souza|123\.456|4111|192\.168|jane\.doe|abc123/);
  });

  it('keeps ordinary copy, title-case subjects, dates and times', () => {
    expect(redactPersonalData('Introducing Our Spring Sale, {{firstName}}!')).toBe('Introducing Our Spring Sale, {{firstName}}!');
    expect(redactPersonalData('Sale ends 2024-01-15 at 10:30, order {{event.orderId}}')).toBe('Sale ends 2024-01-15 at 10:30, order {{event.orderId}}');
  });

  it('masks the name after a greeting followed by a comma', () => {
    expect(redactPersonalData('Hi, Maria, your order shipped')).not.toContain('Maria');
    expect(redactPersonalData('Hello,\nJoão')).not.toContain('João');
  });
});
