import type { grokChat } from './ai.ts';
import { effectiveStoryModelChoice } from './model-choice.ts';
import type { DupCheckChat } from './dup-check.ts';
import { chatWithOperatorBackup } from './automatic-failover.ts';

type ScanChatOptions = NonNullable<Parameters<typeof grokChat>[3]>;
/** The scan's auxiliary calls share its pinned provider, effort and local model. */
export function scanDuplicateChat(
  snapshot: Omit<ScanChatOptions, 'choice'> & { modelChoice: unknown },
  chat: typeof grokChat,
): DupCheckChat {
  /* A model on this machine answers one call at a time. Asked for more, it
   * lets the rest wait inside their own time limit, and they come back empty.
   * This covers the backup too, which a cloud failure can switch to mid-scan. */
  let line: Promise<unknown> = Promise.resolve();
  const inLine: typeof grokChat = (system, user, maxTokens, options) => {
    if (options?.choice !== 'qwen-local' && options?.choice !== 'local-model') return chat(system, user, maxTokens, options);
    const turn = line.then(() => chat(system, user, maxTokens, options));
    line = turn.catch(() => undefined);
    return turn;
  };
  return async (system, user, maxTokens) => {
    const { modelChoice, ...options } = snapshot;
    const choice = effectiveStoryModelChoice(modelChoice);
    const got = await chatWithOperatorBackup(inLine, system, user, maxTokens, { ...options, choice });
    return got.ok ? {ok:true, text:got.text, model:got.meta?.model ?? null} : {ok:false,error:got.error};
  };
}
