import {zodResolver} from '@hookform/resolvers/zod';
import type {Workspace} from '@plunk/db';
import {WorkspaceSchemas} from '@plunk/shared';
import {
  Button,
  Card,
  CardContent,
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  IconSpinner,
  Input,
} from '@plunk/ui';
import {AnimatePresence, motion} from 'framer-motion';
import {NextSeo} from 'next-seo';
import Image from 'next/image';
import Link from 'next/link';
import {useRouter} from 'next/router';
import React, {useState} from 'react';
import {useForm} from 'react-hook-form';
import type {z} from 'zod';

import {useActiveWorkspace} from '../../lib/contexts/ActiveWorkspaceProvider';
import {useLogout} from '../../lib/hooks/useLogout';
import {useWorkspaces} from '../../lib/hooks/useWorkspace';
import {network} from '../../lib/network';
import {t} from '../../lib/i18n';

export default function CreateWorkspace() {
  const {mutate: workspacesMutate} = useWorkspaces();
  const {setActiveWorkspace} = useActiveWorkspace();
  const router = useRouter();
  const logout = useLogout();

  const form = useForm<z.infer<typeof WorkspaceSchemas.create>>({
    resolver: zodResolver(WorkspaceSchemas.create),
    defaultValues: {
      name: '',
    },
  });

  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function onSubmit(values: z.infer<typeof WorkspaceSchemas.create>) {
    try {
      const newWorkspace = await network.fetch<Workspace, typeof WorkspaceSchemas.create>(
        'POST',
        '/users/@me/workspaces',
        values,
      );

      // Refresh the workspaces list
      await workspacesMutate();

      // Set the newly created workspace as active
      setActiveWorkspace(newWorkspace);

      // Redirect into onboarding for this workspace
      await router.push('/onboarding');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : t('Something went wrong'));
    }
  }

  return (
    <>
      <NextSeo title={t('Create workspace')} />
      {/* Same ground, lockup and card rhythm as the auth screens, so signup into first
          workspace reads as one continuous surface. */}
      <div
        className="min-h-[100dvh] flex items-center justify-center py-12"
        style={{
          backgroundColor: '#fafafa',
          backgroundImage: 'radial-gradient(#e5e7eb 1px, transparent 1px)',
          backgroundSize: '20px 20px',
        }}
      >
        <div className="flex flex-col gap-6 max-w-md w-full px-4">
          <div className="flex items-center justify-center gap-2.5">
            <div className="h-8 w-8 rounded-lg bg-white shadow-sm border border-neutral-200 flex items-center justify-center p-1">
              <Image src="/assets/logo.svg" alt="" aria-hidden width={24} height={24} />
            </div>
            <span className="text-lg font-bold tracking-tight text-neutral-900">{t('Plunk')}</span>
          </div>

          <Card>
            <CardContent className="p-0">
              <Form {...form}>
                <form
                  onSubmit={e => {
                    e.preventDefault();
                    void form.handleSubmit(onSubmit)(e);
                  }}
                  className="p-8"
                >
                  <div className="flex flex-col gap-6">
                    <div className="flex flex-col gap-1.5">
                      <h1 className="text-2xl font-bold tracking-tight">{t('Create a workspace')}</h1>
                      <p className="text-sm text-neutral-500">
                        {t('A workspace keeps its own contacts, templates and campaigns. Most teams need only one.')}
                      </p>
                    </div>

                    <FormField
                      control={form.control}
                      name="name"
                      render={({field}) => (
                        <FormItem>
                          <FormLabel>{t('Workspace name')}</FormLabel>
                          <FormControl>
                            <Input placeholder={t('e.g. Northwind Coffee')} autoFocus {...field} />
                          </FormControl>
                          <FormDescription>{t('You can change this later')}</FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <AnimatePresence>
                      {errorMessage && (
                        <motion.p
                          initial={{opacity: 0, y: -10}}
                          animate={{opacity: 1, y: 0}}
                          exit={{opacity: 0, y: -10}}
                          className="text-sm font-medium text-red-500"
                        >
                          {errorMessage}
                        </motion.p>
                      )}
                    </AnimatePresence>

                    <motion.div layout>
                      <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
                        {form.formState.isSubmitting ? (
                          <>
                            <IconSpinner size="sm" className="mr-2" />
                            {t('Creating…')}
                          </>
                        ) : (
                          t('Create workspace')
                        )}
                      </Button>
                    </motion.div>

                    <p className="text-center text-sm text-neutral-500">
                      {t('Joining a team instead? Ask an admin to invite you from Settings → Team.')}
                    </p>
                  </div>
                </form>
              </Form>
            </CardContent>
          </Card>

          {/* The only navigation on this page. Without a workspace the sidebar never renders,
              so this is a zero-workspace user's sole route to their account or to signing out. */}
          <div className="flex items-center justify-center gap-3 text-sm">
            <Link href="/account" className="text-neutral-500 hover:text-neutral-900 transition-colors">
              {t('Account settings')}
            </Link>
            <span className="text-neutral-300" aria-hidden="true">
              ·
            </span>
            <button
              type="button"
              onClick={() => void logout()}
              className="text-neutral-500 hover:text-neutral-900 transition-colors"
            >
              {t('Log out')}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
