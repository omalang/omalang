import { assessCheckpointCompatibility, checkpointKey, type CheckpointContext, type CheckpointEnvelope } from './checkpointIdentity';
import { guidedOutbox, isPatternSlotMode, type createCheckpointStore, type SlotToken } from './checkpointStore';

type RecoveryStore = Pick<ReturnType<typeof createCheckpointStore>, 'listSlotHeaders' | 'inspectSlot' | 'retireSlot'>;
export interface DiscardableCheckpoint { envelope: CheckpointEnvelope; token: SlotToken }

/**
 * What the storage panel calls the session it offers to discard: a title, and the mode it names after it.
 * A Pattern played alone is named "Pattern", not by its host lesson, and its mode is not shown as its raw slot id.
 */
export function checkpointChoiceLabels(
  saved: Pick<CheckpointEnvelope, 'mode' | 'lessonId' | 'language'>,
  lessons: ReadonlyArray<{ id: string; title: string }>,
): { title: string; mode: string } {
  if (isPatternSlotMode(saved.mode)) return { title: 'Pattern', mode: 'pattern' };
  const title = saved.mode === 'daily' ? "Today's session"
    : saved.lessonId === `reading:${saved.language}` ? 'Words from Reading'
    : lessons.find(row => row.id === saved.lessonId)?.title ?? saved.lessonId;
  return { title, mode: saved.mode };
}
export function createCheckpointStorageRecovery(input: {
  store: RecoveryStore;
  owner: () => { product: string; accountId: string };
}) {
  function fence(context: Pick<CheckpointContext,'product'|'accountId'>) {
    const current=input.owner();
    if(current.product!==context.product||current.accountId!==context.accountId) throw Error('Checkpoint owner changed');
  }
  return {
    async oldest(context: Pick<CheckpointContext,'product'|'accountId'|'language'>, exclude: {lessonId:string;mode:string}): Promise<DiscardableCheckpoint|null> {
      fence(context);
      const rows=await input.store.listSlotHeaders({product:context.product,accountId:context.accountId});
      fence(context);
      const candidates=rows.filter(row=>
        row.product===context.product&&row.accountId===context.accountId&&
        !(row.language===context.language&&row.lessonId===exclude.lessonId&&row.mode===exclude.mode)
      ).sort((a,b)=>a.updatedAt-b.updatedAt||checkpointKey(a).localeCompare(checkpointKey(b)));
      for(const row of candidates){
        const inspected=await input.store.inspectSlot(row);
        fence(context);
        // The named choice and token must describe the same unchanged record.
        if(inspected.kind!=='record'||inspected.envelope.id!==row.id||inspected.envelope.revision!==row.revision||
           inspected.envelope.updatedAt!==row.updatedAt||assessCheckpointCompatibility(inspected.envelope,row,Date.now()).kind!=='compatible')continue;
        // A slot that still holds records not yet written to the learner's log is never offered: discarding it frees nothing while they wait.
        if(guidedOutbox(inspected.envelope).length>0)continue;
        return {envelope:inspected.envelope,token:inspected.token};
      }
      return null;
    },
    async discard(candidate: DiscardableCheckpoint) {
      fence(candidate.envelope);
      const result=await input.store.retireSlot({context:candidate.envelope,token:candidate.token,disposition:'discarded',keepUnwritten:true});
      fence(candidate.envelope);
      return result;
    },
  };
}
