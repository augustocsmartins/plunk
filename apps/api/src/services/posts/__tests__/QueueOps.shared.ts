import {lockChannels, queueLockConfig} from '../QueueLock.js';
import {prisma} from './support';

/** Holds a channel's queue lock from another transaction until `release()`, so a write sees a busy queue. */
export async function holdLock(channelId: string, waitMs = 200) {
  let release!: () => void;
  let locked!: () => void;
  const held = new Promise<void>(resolve => (release = resolve));
  const taken = new Promise<void>(resolve => (locked = resolve));
  const holder = prisma.$transaction(async tx => {
    await lockChannels(tx, [channelId]);
    locked();
    await held;
  }, {timeout: 30_000});
  await taken;
  queueLockConfig.waitMs = waitMs;
  return async () => {
    queueLockConfig.waitMs = 5000;
    release();
    await holder;
  };
}
