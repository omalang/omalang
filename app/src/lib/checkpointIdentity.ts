/** Checkpoint headers are local and account-owned. Machine payloads remain
 * unknown here: a compatible header still requires its engine's state
 * validator before anything is restored or any outcome is committed.
 */
export interface CheckpointContext {
 product:string;
 accountId:string;
 language:string;
 lessonId:string;
 mode:string;
 contentVersion:string;
 planFingerprint:string;
}
export interface CheckpointEnvelope extends CheckpointContext {
 schema:1;
 id:string;
 revision:number;
 createdAt:number;
 updatedAt:number;
 expiresAt:number;
 status:"active"|"completed"|"discarded";
 state:unknown;
}
export type CheckpointCompatibility =
 | {kind:"compatible";checkpoint:CheckpointEnvelope}
 | {kind:"missing"|"invalid"|"other-owner"|"incompatible"|"expired"|"retired"};
export const CHECKPOINT_IDLE_LIFETIME_MS=7*24*60*60*1000;

/** Content/plan changes reuse the same slot so stale sessions can be explained. */
export function checkpointKey(context:CheckpointContext):string{
 return JSON.stringify([context.product,context.accountId,context.language,context.lessonId,context.mode]);
}
const text=(value:unknown,max=512):value is string=>typeof value==="string"&&value.length>0&&value.length<=max&&!/[\u0000-\u001f\u007f]/.test(value);
const timestamp=(value:unknown):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=0&&value<=8_640_000_000_000_000;
function validEnvelope(value:unknown):value is CheckpointEnvelope{
 if(!value||typeof value!=="object"||Array.isArray(value))return false;
 const v=value as Record<string,unknown>;
 return v.schema===1&&text(v.id)&&
  ["product","accountId","language","lessonId","mode","contentVersion","planFingerprint"].every(key=>text(v[key]))&&
  typeof v.revision==="number"&&Number.isSafeInteger(v.revision)&&v.revision>=0&&
  timestamp(v.createdAt)&&timestamp(v.updatedAt)&&timestamp(v.expiresAt)&&
  v.createdAt<=v.updatedAt&&v.updatedAt<v.expiresAt&&
  v.expiresAt-v.updatedAt<=CHECKPOINT_IDLE_LIFETIME_MS&&
  ["active","completed","discarded"].includes(v.status as string)&&
  Object.hasOwn(v,"state")&&v.state!==null&&typeof v.state==="object";
}
export function assessCheckpointCompatibility(value:unknown,context:CheckpointContext,now:number):CheckpointCompatibility{
 if(value===undefined)return {kind:"missing"};
 if(!validEnvelope(value)||!timestamp(now))return {kind:"invalid"};
 if(value.product!==context.product||value.accountId!==context.accountId||value.language!==context.language)return {kind:"other-owner"};
 if(value.lessonId!==context.lessonId||value.mode!==context.mode||value.contentVersion!==context.contentVersion||value.planFingerprint!==context.planFingerprint)return {kind:"incompatible"};
 if(value.status!=="active")return {kind:"retired"};
 if(now>=value.expiresAt)return {kind:"expired"};
 return {kind:"compatible",checkpoint:value};
}
