/**
 * The texts of the publishing e-mails, the `lang/en/mail.php` and `lang/pt-BR/mail.php` keys of TryPost
 * (`post_published`, `post_publish_failed`, `post_at_risk`, `post_preview`). A key with two forms is `[one, other]`.
 */
export type MailLocale = 'en' | 'pt-BR';

type Entry = string | readonly [string, string];

const TEXTS: Record<MailLocale, Record<string, Entry>> = {
  en: {
    'post_published.subject': 'Your post was published in :workspace',
    'post_published.title': 'Your post was published',
    'post_published.preview': 'Your post has been published successfully.',
    'post_published.heading': 'Your post was published',
    'post_published.body': 'Your post in the :workspace workspace has been published successfully.',
    'post_published.button': 'View on social network',
    'post_publish_failed.subject': 'Your post failed to publish in :workspace',
    'post_publish_failed.title': 'Your post failed to publish',
    'post_publish_failed.preview': 'Your post failed to publish',
    'post_publish_failed.heading': 'Your post failed to publish',
    'post_publish_failed.body': 'We could not publish your post in :workspace.',
    'post_publish_failed.button': 'View Post',
    'post_at_risk.subject': [':count post is at risk in :workspace', ':count posts are at risk in :workspace'],
    'post_at_risk.title': 'Posts May Fail to Publish',
    'post_at_risk.heading': 'Posts May Fail to Publish',
    'post_at_risk.intro': 'The following social accounts in your :workspace workspace need to be reconnected before these scheduled posts can publish:',
    'post_at_risk.posts_label': [':count post scheduled: :times (:timezone)', ':count posts scheduled: :times (:timezone)'],
    'post_at_risk.reconnect_cta': 'Please reconnect these accounts now to avoid missing your scheduled posts.',
    'post_at_risk.button': 'Reconnect Accounts',
    'post_preview.no_text': 'Post without text',
    'post_preview.error': 'What went wrong',
  },
  'pt-BR': {
    'post_published.subject': 'Sua publicação foi ao ar em :workspace',
    'post_published.title': 'Sua publicação foi ao ar',
    'post_published.preview': 'Sua publicação foi publicada com sucesso.',
    'post_published.heading': 'Sua publicação foi ao ar',
    'post_published.body': 'Sua publicação na área de trabalho :workspace foi publicada com sucesso.',
    'post_published.button': 'Ver na rede social',
    'post_publish_failed.subject': 'Sua publicação falhou em :workspace',
    'post_publish_failed.title': 'Sua publicação falhou',
    'post_publish_failed.preview': 'Sua publicação falhou',
    'post_publish_failed.heading': 'Sua publicação falhou',
    'post_publish_failed.body': 'Não foi possível publicar seu post em :workspace.',
    'post_publish_failed.button': 'Ver publicação',
    'post_at_risk.subject': [':count publicação em risco em :workspace', ':count publicações em risco em :workspace'],
    'post_at_risk.title': 'Publicações podem falhar',
    'post_at_risk.heading': 'Publicações podem falhar',
    'post_at_risk.intro': 'As contas a seguir na área de trabalho :workspace precisam ser reconectadas antes que estas publicações agendadas possam ir ao ar:',
    'post_at_risk.posts_label': [':count publicação agendada: :times (:timezone)', ':count publicações agendadas: :times (:timezone)'],
    'post_at_risk.reconnect_cta': 'Reconecte estas contas agora para não perder suas publicações agendadas.',
    'post_at_risk.button': 'Reconectar contas',
    'post_preview.no_text': 'Publicação sem texto',
    'post_preview.error': 'O que aconteceu',
  },
};

/** `__()` / `trans_choice()` of the TryPost mail files: `:name` replacements, and `count` picks the singular form when it is 1. */
export function postMailText(locale: MailLocale, key: string, replacements: Record<string, string | number> = {}, count?: number): string {
  const entry = TEXTS[locale][key] ?? TEXTS.en[key] ?? key;
  const template = typeof entry === 'string' ? entry : count === 1 ? entry[0] : entry[1];
  return Object.entries(replacements).reduce((text, [name, value]) => text.replaceAll(`:${name}`, String(value)), template);
}
