import type {Campaign, Contact, Segment, Template, Workflow} from '@plunk/db';
import type {CursorPaginatedResponse, PaginatedResponse} from '@plunk/types';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  Kbd,
} from '@plunk/ui';
import {
  Activity,
  BarChart3,
  BookOpen,
  Check,
  Clock,
  Copy,
  FileText,
  FolderOpen,
  Layers,
  LayoutDashboard,
  Megaphone,
  Plus,
  Settings,
  UserCog,
  Users,
  Workflow as WorkflowIcon,
} from 'lucide-react';
import {useRouter} from 'next/router';
import {useEffect, useMemo, useRef, useState} from 'react';
import {toast} from 'sonner';
import useSWR from 'swr';
import {useActiveWorkspace} from '../lib/contexts/ActiveWorkspaceProvider';
import {WIKI_URI} from '../lib/constants';
import {addRecentPage, getRecentPages} from '../lib/recentPages';
import {t} from '../lib/i18n';

interface Action {
  label: string;
  href: string;
  icon: React.ComponentType<{className?: string}>;
  keywords: string;
  shortcut: [string, string];
}

const NAV_ACTIONS: Action[] = [
  {label: t('Dashboard'), href: '/', icon: LayoutDashboard, keywords: 'home overview', shortcut: ['G', 'D']},
  {label: t('Contacts'), href: '/contacts', icon: Users, keywords: 'subscribers people', shortcut: ['G', 'C']},
  {label: t('Segments'), href: '/segments', icon: Layers, keywords: 'groups filters', shortcut: ['G', 'S']},
  {label: t('Activity'), href: '/activity', icon: Activity, keywords: 'log events', shortcut: ['G', 'L']},
  {label: t('Analytics'), href: '/analytics', icon: BarChart3, keywords: 'stats metrics', shortcut: ['G', 'A']},
  {label: t('Templates'), href: '/templates', icon: FileText, keywords: 'email design', shortcut: ['G', 'T']},
  {label: t('Workflows'), href: '/workflows', icon: WorkflowIcon, keywords: 'automation trigger', shortcut: ['G', 'W']},
  {label: t('Campaigns'), href: '/campaigns', icon: Megaphone, keywords: 'broadcast newsletter', shortcut: ['G', 'M']},
  {label: t('Settings'), href: '/settings', icon: Settings, keywords: 'config workspace billing', shortcut: ['G', ',']},
  {label: t('Account'), href: '/account', icon: UserCog, keywords: 'profile password delete account me', shortcut: ['G', 'U']},
];

const CREATE_ACTIONS: Action[] = [
  {label: t('New campaign'), href: '/campaigns/create', icon: Plus, keywords: 'create broadcast', shortcut: ['N', 'C']},
  {label: t('New template'), href: '/templates/create', icon: Plus, keywords: 'create email design', shortcut: ['N', 'T']},
  {label: t('New segment'), href: '/segments/new', icon: Plus, keywords: 'create group filter', shortcut: ['N', 'S']},
  {label: t('New workflow'), href: '/workflows', icon: Plus, keywords: 'create automation trigger', shortcut: ['N', 'W']},
];

// Chord map: first-key → second-key → action
const CHORDS: Record<string, Record<string, Action>> = {};
for (const action of [...NAV_ACTIONS, ...CREATE_ACTIONS]) {
  const [first, second] = action.shortcut;
  const f = first.toLowerCase();
  const s = second.toLowerCase();
  CHORDS[f] ??= {};
  CHORDS[f][s] = action;
}

function matches(text: string, query: string): boolean {
  return text.toLowerCase().includes(query.toLowerCase());
}

function ShortcutHint({shortcut}: {shortcut: [string, string]}) {
  return (
    <span className="ml-auto flex items-center gap-0.5 shrink-0">
      <Kbd>{shortcut[0]}</Kbd>
      <Kbd>{shortcut[1]}</Kbd>
    </span>
  );
}

export function CommandPalette() {
  const router = useRouter();
  const {activeWorkspace, availableWorkspaces, setActiveWorkspace} = useActiveWorkspace();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const chordKeyRef = useRef<string | null>(null);
  const chordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const recentPages = useMemo(() => (open ? getRecentPages() : []), [open]);

  const fireChord = (key: string): boolean => {
    if (chordKeyRef.current) {
      const action = CHORDS[chordKeyRef.current]?.[key];
      chordKeyRef.current = null;
      if (chordTimerRef.current) clearTimeout(chordTimerRef.current);
      if (action) {
        void router.push(action.href);
        addRecentPage({label: action.label, href: action.href});
        setOpen(false);
        return true;
      }
    } else if (CHORDS[key]) {
      chordKeyRef.current = key;
      chordTimerRef.current = setTimeout(() => {
        chordKeyRef.current = null;
      }, 1500);
      return true;
    }
    return false;
  };

  // ⌘K — global toggle
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen(prev => !prev);
        return;
      }
      // Chord shortcuts when focus is not in any input (e.g. user tabbed away or clicked body)
      if (openRef.current || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;
      if (fireChord(e.key.toLowerCase())) e.preventDefault();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  useEffect(() => {
    if (!open) {
      const timer = setTimeout(() => {
        setQuery('');
        setDebouncedQuery('');
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [open]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 200);
    return () => clearTimeout(timer);
  }, [query]);

  const shouldSearch = open && debouncedQuery.length > 0;

  const {data: contactsData} = useSWR<CursorPaginatedResponse<Contact>>(
    shouldSearch ? `/contacts?search=${encodeURIComponent(debouncedQuery)}&limit=5` : null,
    {revalidateOnFocus: false},
  );
  const {data: templatesData} = useSWR<PaginatedResponse<Template>>(
    shouldSearch ? `/templates?search=${encodeURIComponent(debouncedQuery)}&pageSize=5` : null,
    {revalidateOnFocus: false},
  );
  const {data: workflowsData} = useSWR<PaginatedResponse<Workflow>>(
    shouldSearch ? `/workflows?search=${encodeURIComponent(debouncedQuery)}&pageSize=5` : null,
    {revalidateOnFocus: false},
  );
  const {data: segmentsData} = useSWR<Segment[]>(shouldSearch ? '/segments' : null, {
    revalidateOnFocus: false,
  });
  const {data: campaignsData} = useSWR<PaginatedResponse<Campaign>>(shouldSearch ? '/campaigns?pageSize=20' : null, {
    revalidateOnFocus: false,
  });

  const contacts = contactsData?.data ?? [];
  const templates = templatesData?.data ?? [];
  const workflows = workflowsData?.data ?? [];
  const segments = (segmentsData ?? []).filter(s => matches(s.name, debouncedQuery));
  const campaigns = (campaignsData?.data ?? []).filter(
    c => matches(c.name, debouncedQuery) || matches(c.subject ?? '', debouncedQuery),
  );

  const filteredNavActions = shouldSearch
    ? NAV_ACTIONS.filter(a => matches(a.label, query) || matches(a.keywords, query))
    : NAV_ACTIONS;

  const filteredCreateActions = shouldSearch
    ? CREATE_ACTIONS.filter(a => matches(a.label, query) || matches(a.keywords, query))
    : CREATE_ACTIONS;

  const filteredWorkspaces = availableWorkspaces.filter(p => matches(p.name, debouncedQuery || query));

  const switchWorkspace = (workspace: (typeof availableWorkspaces)[number]) => {
    setActiveWorkspace(workspace);
    setOpen(false);
  };

  const navigate = (href: string, label: string) => {
    void router.push(href);
    addRecentPage({label, href});
    setOpen(false);
  };

  const copySecretKey = () => {
    if (!activeWorkspace?.secret) return;
    void navigator.clipboard.writeText(activeWorkspace.secret);
    toast.success(t('Secret key copied'));
    setOpen(false);
  };

  const copyPublicKey = () => {
    if (!activeWorkspace?.public) return;
    void navigator.clipboard.writeText(activeWorkspace.public);
    toast.success(t('Public key copied'));
    setOpen(false);
  };

  const hasResults = shouldSearch
    ? contacts.length > 0 ||
      campaigns.length > 0 ||
      templates.length > 0 ||
      workflows.length > 0 ||
      segments.length > 0 ||
      filteredNavActions.length > 0 ||
      filteredCreateActions.length > 0 ||
      filteredWorkspaces.length > 0
    : true;

  return (
    <CommandDialog open={open} onOpenChange={setOpen}>
      <CommandInput placeholder={t('Search or jump to…')} value={query} onValueChange={setQuery} />
      <CommandList className="pb-2">
        {!hasResults && <CommandEmpty>{t('No results for “')}{query}&rdquo;</CommandEmpty>}

        {!shouldSearch && recentPages.length > 0 && (
          <CommandGroup heading={t('Recent')}>
            {recentPages.map(page => (
              <CommandItem
                key={page.href}
                value={`recent-${page.href}`}
                onSelect={() => navigate(page.href, page.label)}
              >
                <Clock className="mr-3 h-4 w-4 text-neutral-400 shrink-0" />
                <span>{page.label}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {shouldSearch && contacts.length > 0 && (
          <>
            <CommandGroup heading={t('Contacts')}>
              {contacts.map(contact => (
                <CommandItem
                  key={contact.id}
                  value={`contact-${contact.id}-${contact.email}`}
                  onSelect={() => navigate(`/contacts/${contact.id}`, contact.email)}
                >
                  <Users className="mr-3 h-4 w-4 text-neutral-400 shrink-0" />
                  <span>{contact.email}</span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
          </>
        )}

        {shouldSearch && campaigns.length > 0 && (
          <>
            <CommandGroup heading={t('Campaigns')}>
              {campaigns.map(campaign => (
                <CommandItem
                  key={campaign.id}
                  value={`campaign-${campaign.id}-${campaign.name}`}
                  onSelect={() => navigate(`/campaigns/${campaign.id}`, campaign.name)}
                >
                  <Megaphone className="mr-3 h-4 w-4 text-neutral-400 shrink-0" />
                  <span>{campaign.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
          </>
        )}

        {shouldSearch && templates.length > 0 && (
          <>
            <CommandGroup heading={t('Templates')}>
              {templates.map(template => (
                <CommandItem
                  key={template.id}
                  value={`template-${template.id}-${template.name}`}
                  onSelect={() => navigate(`/templates/${template.id}`, template.name)}
                >
                  <FileText className="mr-3 h-4 w-4 text-neutral-400 shrink-0" />
                  <span>{template.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
          </>
        )}

        {shouldSearch && workflows.length > 0 && (
          <>
            <CommandGroup heading={t('Workflows')}>
              {workflows.map(workflow => (
                <CommandItem
                  key={workflow.id}
                  value={`workflow-${workflow.id}-${workflow.name}`}
                  onSelect={() => navigate(`/workflows/${workflow.id}`, workflow.name)}
                >
                  <WorkflowIcon className="mr-3 h-4 w-4 text-neutral-400 shrink-0" />
                  <span>{workflow.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
          </>
        )}

        {shouldSearch && segments.length > 0 && (
          <>
            <CommandGroup heading={t('Segments')}>
              {segments.map(segment => (
                <CommandItem
                  key={segment.id}
                  value={`segment-${segment.id}-${segment.name}`}
                  onSelect={() => navigate(`/segments/${segment.id}`, segment.name)}
                >
                  <Layers className="mr-3 h-4 w-4 text-neutral-400 shrink-0" />
                  <span>{segment.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
          </>
        )}

        {availableWorkspaces.length > 1 && filteredWorkspaces.length > 0 && (
          <>
            <CommandGroup heading={t('Switch workspace')}>
              {filteredWorkspaces.map(workspace => (
                <CommandItem
                  key={workspace.id}
                  value={`workspace-${workspace.id}-${workspace.name}`}
                  onSelect={() => switchWorkspace(workspace)}
                >
                  <FolderOpen className="mr-3 h-4 w-4 text-neutral-400 shrink-0" />
                  <span>{workspace.name}</span>
                  {workspace.id === activeWorkspace?.id && (
                    <Check className="ml-auto h-4 w-4 text-neutral-400 shrink-0" />
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
          </>
        )}

        {filteredNavActions.length > 0 && (
          <CommandGroup heading={t('Go to')}>
            {filteredNavActions.map(action => {
              const Icon = action.icon;
              return (
                <CommandItem
                  key={action.href}
                  value={`nav-${action.href}-${action.label}-${action.keywords}`}
                  onSelect={() => navigate(action.href, action.label)}
                >
                  <Icon className="mr-3 h-4 w-4 text-neutral-400 shrink-0" />
                  <span>{action.label}</span>
                  <ShortcutHint shortcut={action.shortcut} />
                </CommandItem>
              );
            })}
          </CommandGroup>
        )}

        {filteredCreateActions.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading={t('Create')}>
              {filteredCreateActions.map(action => {
                const Icon = action.icon;
                return (
                  <CommandItem
                    key={action.href + action.label}
                    value={`create-${action.label}-${action.keywords}`}
                    onSelect={() => navigate(action.href, action.label)}
                  >
                    <Icon className="mr-3 h-4 w-4 text-neutral-400 shrink-0" />
                    <span>{action.label}</span>
                    <ShortcutHint shortcut={action.shortcut} />
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </>
        )}

        {(!shouldSearch || matches(t('api key copy code developer'), query)) && (
          <>
            <CommandSeparator />
            <CommandGroup heading={t('Developer')}>
              {activeWorkspace?.secret && (!shouldSearch || matches(t('copy secret key private developer'), query)) && (
                <CommandItem value="copy-secret-key-private-developer" onSelect={copySecretKey}>
                  <Copy className="mr-3 h-4 w-4 text-neutral-400 shrink-0" />
                  <span>{t('Copy secret key')}</span>
                  <span className="ml-auto font-mono text-xs text-neutral-400 truncate max-w-[120px]">
                    {activeWorkspace.secret.slice(0, 8)}…
                  </span>
                </CommandItem>
              )}
              {activeWorkspace?.public &&
                (!shouldSearch || matches(t('copy public key frontend client developer'), query)) && (
                  <CommandItem value="copy-public-key-frontend-client-developer" onSelect={copyPublicKey}>
                    <Copy className="mr-3 h-4 w-4 text-neutral-400 shrink-0" />
                    <span>{t('Copy public key')}</span>
                    <span className="ml-auto font-mono text-xs text-neutral-400 truncate max-w-[120px]">
                      {activeWorkspace.public.slice(0, 8)}…
                    </span>
                  </CommandItem>
                )}
              {(!shouldSearch || matches(t('documentation docs wiki help'), query)) && (
                <CommandItem
                  value="open-documentation-docs-wiki-help"
                  onSelect={() => {
                    window.open(WIKI_URI, '_blank', 'noopener,noreferrer');
                    setOpen(false);
                  }}
                >
                  <BookOpen className="mr-3 h-4 w-4 text-neutral-400 shrink-0" />
                  <span>{t('Documentation')}</span>
                </CommandItem>
              )}
            </CommandGroup>
          </>
        )}
      </CommandList>

      <div className="flex items-center justify-between border-t border-neutral-100 px-4 py-2.5">
        <span className="text-xs text-neutral-400">
          <Kbd>G</Kbd> {t('go to ·')}{' '}<Kbd>N</Kbd> new
        </span>
        <span className="flex items-center gap-3">
          <span className="flex items-center gap-1 text-xs text-neutral-400">
            <Kbd>↑↓</Kbd> {t('navigate')}
          </span>
          <span className="flex items-center gap-1 text-xs text-neutral-400">
            <Kbd>↵</Kbd> {t('open')}
          </span>
          <span className="flex items-center gap-1 text-xs text-neutral-400">
            <Kbd>esc</Kbd> {t('close')}
          </span>
        </span>
      </div>
    </CommandDialog>
  );
}
