import {avatarGradient} from '../lib/avatar';
import {useActiveWorkspace} from '../lib/contexts/ActiveWorkspaceProvider';
import {useConfig} from '../lib/hooks/useConfig';
import {useLogout} from '../lib/hooks/useLogout';
import {useUser} from '../lib/hooks/useUser';
import {WIKI_URI} from '../lib/constants';
import {OnboardingBanner} from './onboarding/OnboardingBanner';
import {NotificationsMenu} from './NotificationsMenu';
import {SidebarChannels} from './SidebarChannels';
import {
  Activity,
  BarChart3,
  BookOpen,
  CalendarClock,
  ChevronDown,
  FileText,
  Globe,
  Heart,
  Inbox,
  Layers,
  LayoutDashboard,
  Lightbulb,
  LogOut,
  Megaphone,
  Menu,
  Plus,
  Settings,
  UserCog,
  Users,
  Workflow
} from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import {useRouter} from 'next/router';
import {useMemo, useState} from 'react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@plunk/ui';
import {t} from '../lib/i18n';
import {usePublishView} from '../lib/publishView';
import {GlobalPostComposer} from './publish/composer/GlobalPostComposer';
import {openPostComposer} from './publish/composer/composerStore';

interface DashboardLayoutProps {
  children: React.ReactNode;
}

interface NavItem {
  name: string;
  href: string;
  icon: React.ComponentType<{className?: string}>;
  requiresInstagram?: boolean;
  /** The pathname prefix that marks the item active when it is not the href's own (Publish opens the remembered view). */
  activePrefix?: string;
}

interface NavSection {
  title?: string;
  items: NavItem[];
}

/** Stands for the remembered Publish view (list, calendar or board); the layout swaps it for the real address. */
export const PUBLISH_HREF = '/publish';

const navigation: NavSection[] = [
  {
    items: [
      {name: t('Dashboard'), href: '/', icon: LayoutDashboard},
      {name: t('Contacts'), href: '/contacts', icon: Users},
      {name: t('Segments'), href: '/segments', icon: Layers},
      {name: t('Activity'), href: '/activity', icon: Activity},
      {name: t('Analytics'), href: '/analytics', icon: BarChart3},
    ],
  },
  {
    title: t('Content'),
    items: [
      {name: t('Create'), href: '/create/ideas', icon: Lightbulb, activePrefix: '/create'},
      {name: t('Publish'), href: PUBLISH_HREF, icon: CalendarClock, activePrefix: '/publish'},
    ],
  },
  {
    title: t('Automations'),
    items: [
      {name: t('Templates'), href: '/templates', icon: FileText},
      {name: t('Workflows'), href: '/workflows', icon: Workflow},
      {name: 'Inbox', href: '/inbox', icon: Inbox, requiresInstagram: true},
    ],
  },
  {
    items: [{name: t('Campaigns'), href: '/campaigns', icon: Megaphone}],
  },
];

const GLOBAL_VIEW_HREF = '/analytics/global';

export function DashboardLayout({children}: DashboardLayoutProps) {
  const router = useRouter();
  const {data: user} = useUser();
  const handleLogout = useLogout();
  const {data: config} = useConfig();
  const {activeWorkspace, availableWorkspaces, setActiveWorkspace} = useActiveWorkspace();
  const {publishUrl} = usePublishView();
  const [showMobileMenu, setShowMobileMenu] = useState(false);
  // The cross-workspace analytics: only worth offering once there is more than one workspace
  const showGlobalView = availableWorkspaces.length > 1;
  const inGlobalView = router.pathname === GLOBAL_VIEW_HREF;

  // Sort workspaces alphabetically by name
  const sortedWorkspaces = useMemo(() => {
    return [...availableWorkspaces].sort((a, b) => a.name.localeCompare(b.name));
  }, [availableWorkspaces]);

  // Sidebar content (reusable for both desktop and mobile)
  const getSidebarContent = () => (
    <>
      {/* Logo */}
      <div className="h-16 flex items-center justify-between px-6 border-b border-neutral-200">
        <div className="flex items-center gap-2">
          <Image src="/assets/logo.png" alt={t('Plunk')} width={28} height={28} className="rounded" />
          <h1 className="text-xl font-bold text-neutral-900">{t('Plunk')}</h1>
        </div>
        <button
          onClick={() => document.dispatchEvent(new KeyboardEvent('keydown', {key: 'k', metaKey: true, bubbles: true}))}
          className="hidden lg:flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-medium text-neutral-400 bg-neutral-100 border border-neutral-200 rounded hover:bg-neutral-200 hover:text-neutral-600 transition-colors cursor-pointer"
        >
          <span>⌘</span>
          <span>K</span>
        </button>
      </div>

      {/* Workspace Switcher */}
      <div className="p-4 border-b border-neutral-200">
        <DropdownMenu>
          <DropdownMenuTrigger className="group w-full flex items-center justify-between px-3 py-2 text-sm rounded-lg hover:bg-neutral-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <div className="h-8 w-8 rounded-lg bg-neutral-100 text-neutral-700 flex items-center justify-center text-xs font-medium flex-shrink-0">
                {inGlobalView ? <Globe className="h-4 w-4" /> : activeWorkspace?.name.charAt(0).toUpperCase() || 'P'}
              </div>
              <span className="font-medium text-neutral-900 truncate">
                {inGlobalView ? t('Global view') : activeWorkspace?.name || t('Select workspace')}
              </span>
            </div>
            <ChevronDown className="h-4 w-4 text-neutral-500 flex-shrink-0 transition-transform duration-200 group-data-[state=open]:rotate-180" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="min-w-[var(--radix-dropdown-menu-trigger-width)] max-h-[400px] overflow-y-auto"
          >
            {showGlobalView && (
              <>
                <DropdownMenuItem asChild className="gap-2 px-3 py-2 cursor-pointer">
                  <Link href={GLOBAL_VIEW_HREF} onClick={() => setShowMobileMenu(false)}>
                    <div className="h-6 w-6 rounded-md bg-neutral-100 text-neutral-700 flex items-center justify-center flex-shrink-0">
                      <Globe className="h-3.5 w-3.5" />
                    </div>
                    <span className="flex-1 min-w-0 text-left">
                      <span className="block text-neutral-900 truncate">{t('Global view')}</span>
                      <span className="block text-xs text-neutral-500 truncate">{t('Analytics across all workspaces')}</span>
                    </span>
                    {inGlobalView && <div className="ml-auto h-1.5 w-1.5 rounded-full bg-neutral-900 flex-shrink-0" />}
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            {sortedWorkspaces.map(workspace => (
              <DropdownMenuItem
                key={workspace.id}
                onSelect={() => setActiveWorkspace(workspace)}
                className="gap-2 px-3 py-2 cursor-pointer"
              >
                <div className="h-6 w-6 rounded-md bg-neutral-100 text-neutral-700 flex items-center justify-center text-xs font-medium flex-shrink-0">
                  {workspace.name.charAt(0).toUpperCase()}
                </div>
                <span className="text-neutral-900 text-left flex-1 truncate">{workspace.name}</span>
                {!inGlobalView && activeWorkspace?.id === workspace.id && (
                  <div className="ml-auto h-1.5 w-1.5 rounded-full bg-neutral-900 flex-shrink-0" />
                )}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild className="gap-2 px-3 py-2 cursor-pointer text-neutral-700">
              <Link href="/workspaces/create" onClick={() => setShowMobileMenu(false)}>
                <Plus className="h-4 w-4" />
                <span>{t('Create workspace')}</span>
              </Link>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* New post shortcut: opens the composer on the Publish page (`?compose=1`). Always visible, as in TryPost. */}
      {(
        <div className="px-4 pt-4">
          <Button asChild className="w-full" data-testid="sidebar-new-post">
            <Link
              href={`${publishUrl}${publishUrl.includes('?') ? '&' : '?'}compose=1`}
              onClick={event => {
                // The composer opens over the page the user is on (TryPost's global composer); the link stays for new tabs.
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                event.preventDefault();
                setShowMobileMenu(false);
                openPostComposer();
              }}
            >
              <Plus className="h-4 w-4" />
              {t('New post')}
            </Link>
          </Button>
        </div>
      )}

      {/* Navigation */}
      <nav className="max-h-[55%] shrink-0 px-3 py-4 overflow-y-auto">
        {navigation.map((section, sectionIndex) => (
          <div key={sectionIndex} className={sectionIndex > 0 ? 'mt-6' : ''}>
            {section.title && (
              <p className="px-3 mb-2 text-xs font-semibold text-neutral-500 uppercase tracking-wider">
                {section.title}
              </p>
            )}
            <div className="space-y-1">
              {section.items.filter(item => !item.requiresInstagram || config?.features.socialChannels?.enabled).map(item => {
                const prefix = item.activePrefix ?? item.href;
                const isActive = prefix === '/' ? router.pathname === prefix : router.pathname.startsWith(prefix);
                const Icon = item.icon;
                return (
                  <Link
                    key={t(item.name)}
                    href={item.href === PUBLISH_HREF ? publishUrl : item.href}
                    data-testid={`nav-${item.activePrefix ?? item.href}`}
                    onClick={() => setShowMobileMenu(false)}
                    className={`flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
                      isActive
                        ? 'bg-neutral-100 text-neutral-900'
                        : 'text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900'
                    }`}
                  >
                    <Icon className="h-5 w-5" />
                    {t(item.name)}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Connected channels: publish links, submenus and, for admins, the order by drag (TryPost's NavChannels). */}
      <div className="flex min-h-0 flex-1 flex-col" data-testid="sidebar-channels-area">
        <SidebarChannels onNavigate={() => setShowMobileMenu(false)} />
      </div>

      {/* Settings & User Menu */}
      <div className="border-t border-neutral-200 p-3 space-y-1">
        <NotificationsMenu />

        <a
          href={WIKI_URI}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-lg transition-colors text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <BookOpen className="h-5 w-5" />
          {t('Documentation')}
        </a>

        {config?.features.sponsor.enabled && (
          <a
            href="https://github.com/sponsors/driaug"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-lg transition-colors text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <Heart className="h-5 w-5" />
            {t('Sponsor')}
          </a>
        )}

        <Link
          href="/settings"
          onClick={() => setShowMobileMenu(false)}
          className={`flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
            router.pathname.startsWith('/settings')
              ? 'bg-neutral-100 text-neutral-900'
              : 'text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900'
          }`}
        >
          <Settings className="h-5 w-5" />
          {t('Settings')}
        </Link>

        <DropdownMenu>
          <DropdownMenuTrigger className="group w-full flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-lg text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
            <div
              className="h-5 w-5 rounded-full text-white flex items-center justify-center text-[10px] font-semibold flex-shrink-0"
              style={{background: avatarGradient(user?.email ?? '')}}
            >
              {user?.email?.charAt(0).toUpperCase() ?? '?'}
            </div>
            <span className="flex-1 text-left truncate">{t('Account')}</span>
            <ChevronDown className="h-4 w-4 text-neutral-500 transition-transform duration-200 group-data-[state=open]:rotate-180" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-[var(--radix-dropdown-menu-trigger-width)]">
            <DropdownMenuLabel className="px-3 py-2 font-normal text-xs text-neutral-500 truncate">
              {user?.email}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild className="gap-2 px-3 py-2 cursor-pointer text-neutral-700">
              <Link href="/account" onClick={() => setShowMobileMenu(false)}>
                <UserCog className="h-4 w-4" />
                <span>{t('Account settings')}</span>
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => void handleLogout()}
              className="gap-2 px-3 py-2 cursor-pointer text-red-600 focus:text-red-600"
            >
              <LogOut className="h-4 w-4" />
              <span>{t('Log out')}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </>
  );

  return (
    <div className="flex h-screen bg-neutral-50">
      {/* Desktop Sidebar - Hidden on mobile */}
      <div className="hidden lg:flex w-64 bg-white border-r border-neutral-200 flex-col">
        {getSidebarContent()}
      </div>

      {/* Mobile Sidebar Overlay */}
      {showMobileMenu && (
        <div className="fixed inset-0 z-40 lg:hidden" onClick={() => setShowMobileMenu(false)}>
          <div className="absolute inset-0 bg-black/50" />
        </div>
      )}

      {/* Mobile Sidebar */}
      <div
        className={`fixed inset-y-0 left-0 z-50 w-64 bg-white transform transition-transform duration-300 ease-in-out lg:hidden ${
          showMobileMenu ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex flex-col h-full">{getSidebarContent()}</div>
      </div>

      {/* Main Content */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Mobile Header - Only visible on mobile */}
        <div className="lg:hidden h-16 bg-white border-b border-neutral-200 flex items-center px-4">
          <button
            onClick={() => setShowMobileMenu(true)}
            className="p-2 rounded-lg hover:bg-neutral-100 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            aria-label={t('Open menu')}
          >
            <Menu className="h-6 w-6 text-neutral-900" />
          </button>
          <div className="flex items-center gap-2 ml-4">
            <Image src="/assets/logo.png" alt={t('Plunk')} width={24} height={24} className="rounded" />
            <h1 className="text-lg font-bold text-neutral-900">{t('Plunk')}</h1>
          </div>
        </div>

        {/* Page Content */}
        <main className="flex-1 overflow-y-auto">
          <div className="max-w-7xl mx-auto px-4 py-4 sm:px-6 sm:py-6 lg:px-8 lg:py-8">
            <OnboardingBanner />
            {children}
          </div>
        </main>
      </div>
      <GlobalPostComposer />
    </div>
  );
}
