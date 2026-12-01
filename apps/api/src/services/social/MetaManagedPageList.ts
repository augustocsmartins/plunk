import {z} from 'zod';

const managedPageSchema = z.object({
  id: z.string().min(1),
  access_token: z.string().nullish(),
}).passthrough();

type ManagedPage = z.infer<typeof managedPageSchema>;

/** Preserve tokenless pages so callers can distinguish missing access from missing pages. */
export function mergeManagedPages(rows: unknown[]): ManagedPage[] {
  const pages = new Map<string, ManagedPage>();
  for (const row of rows) {
    const parsed = managedPageSchema.safeParse(row);
    if (!parsed.success) continue;
    const existing = pages.get(parsed.data.id);
    if (!existing || (!existing.access_token?.trim() && parsed.data.access_token?.trim())) {
      if (existing) pages.delete(parsed.data.id);
      pages.set(parsed.data.id, parsed.data);
    }
  }
  return [...pages.values()].sort((a, b) => Number(!a.access_token?.trim()) - Number(!b.access_token?.trim()));
}

export function publishableManagedPages(pages: ManagedPage[]): ManagedPage[] {
  return pages.filter(page => Boolean(page.access_token?.trim()));
}
