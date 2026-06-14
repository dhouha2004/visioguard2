import { useEffect, useRef } from 'react';

import { stopSpeaking } from '@/services/accessibility';

type PageAudioStopHandler = () => void | Promise<void>;
type StopAllPageAudioOptions = {
  awaitHandlers?: boolean;
};

const pageAudioStopHandlers = new Set<PageAudioStopHandler>();

export function registerPageAudioStopHandler(handler: PageAudioStopHandler): () => void {
  pageAudioStopHandlers.add(handler);

  return () => {
    pageAudioStopHandlers.delete(handler);
  };
}

export function usePageAudioStopHandler(handler: PageAudioStopHandler): void {
  const handlerRef = useRef<PageAudioStopHandler>(handler);
  handlerRef.current = handler;

  useEffect(() => {
    return registerPageAudioStopHandler(() => handlerRef.current());
  }, []);
}

export async function stopAllPageAudio(
  options: StopAllPageAudioOptions = {}
): Promise<void> {
  stopSpeaking();

  const handlers = Array.from(pageAudioStopHandlers);
  const stopTasks = handlers.map((handler) => Promise.resolve().then(() => handler()));

  if (options.awaitHandlers === false) {
    void Promise.allSettled(stopTasks);
    return;
  }

  await Promise.allSettled(stopTasks);
}
