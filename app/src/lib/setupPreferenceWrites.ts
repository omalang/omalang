import { AUDIO_AUTOPLAY_STORAGE_KEY } from "./audio/autoplayPreference";
import {
 EXERCISE_TYPES_STORAGE_KEY, normalizeExerciseTypes, serializeExerciseTypes,
 type ExerciseTypeSelection,
} from "./exerciseTypes";
import {
 CLOZE_ANSWER_MODE_STORAGE_KEY, IMMEDIATE_REVIEW_STORAGE_KEY,
 studyPreferencesIntakeKey, TYPING_EXERCISES_STORAGE_KEY,
 isSelectableClozeAnswerMode, type SelectableClozeAnswerMode,
} from "./studyPreferences";
import { sendPracticeChoice } from "./syncSettings";

type SetupPreferenceChange =
 | {kind:"immediateReview";value:boolean}
 | {kind:"autoplayAudio";value:boolean}
 | {kind:"clozeAnswerMode";value:SelectableClozeAnswerMode}
 | {kind:"exerciseTypes";value:ExerciseTypeSelection}
 | {kind:"complete"};
type PreferenceStore = Pick<Storage,"getItem"|"setItem"|"removeItem">;

/** Setup exposes failed writes. Legacy best-effort callers keep their existing
 * behavior. Only the named device preference keys participate in recovery.
 * localStorage is not transactional: rollback is best effort and failure is
 * always reported, so the UI cannot claim completion after a partial write. */
export function persistSetupPreference(store:PreferenceStore,change:SetupPreferenceChange):void {
 let entries: [string,string][];
 let practice: Parameters<typeof sendPracticeChoice>[0] | null = null;
 switch(change.kind){
  case "immediateReview":
   if(typeof change.value!=="boolean")throw Error("Invalid study preference");
   entries=[[IMMEDIATE_REVIEW_STORAGE_KEY,String(change.value)]];break;
  case "autoplayAudio":
   if(typeof change.value!=="boolean")throw Error("Invalid study preference");
   entries=[[AUDIO_AUTOPLAY_STORAGE_KEY,String(change.value)]];break;
  case "clozeAnswerMode":
   if(!isSelectableClozeAnswerMode(change.value))throw Error("Invalid study preference");
   entries=[[CLOZE_ANSWER_MODE_STORAGE_KEY,change.value]];
   practice={key:"sentence_practice",value:change.value};break;
  case "exerciseTypes": {
   const normalized=normalizeExerciseTypes(change.value);
   entries=[[EXERCISE_TYPES_STORAGE_KEY,serializeExerciseTypes(normalized)],
    [TYPING_EXERCISES_STORAGE_KEY,String(normalized.typed)]];
   practice={key:"exercise_types",value:serializeExerciseTypes(normalized)};break;
  }
  case "complete":entries=[[studyPreferencesIntakeKey(),"1"]];break;
  default:throw Error("Invalid study preference");
 }
 try {
  const previous=entries.map(([key])=>[key,store.getItem(key)] as const);
  try{
   for(const [key,value]of entries)store.setItem(key,value);
   for(const [key,value]of entries)if(store.getItem(key)!==value)throw Error("Unconfirmed write");
  }catch(error){
   for(const [key,value]of previous){
    try{if(value===null)store.removeItem(key);else store.setItem(key,value);}
    catch{/* Surface the failed save even when storage also refuses recovery. */}
   }
   throw error;
  }
 }catch{
  throw Error("The study preference could not be saved.");
 }
 if(practice)sendPracticeChoice(practice);
}
