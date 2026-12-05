import { displayTarget, teachingCue, type LessonMember } from "./content";
import { courseDef } from "./displayOverrides";
import {
  InvalidExerciseCheckpointError,
  restoreExerciseSnapshot,
  type ExerciseSnapshot,
} from "./exerciseCheckpoint";
import {
  genderPrompt,
  grammaticalArticle,
  grammaticalInfinitiveMarker,
} from "./gender";

function incompatible(): never {
  throw new InvalidExerciseCheckpointError();
}

/** Validate a structurally accepted snapshot against the rehydrated member
 * before Resume is offered. Renderer validation remains in place as a second
 * boundary and consumes the same content-derived contexts. */
export function validateResumeExercise(
  snapshot: ExerciseSnapshot | null,
  member: LessonMember | null,
  language: string,
): void {
  if (snapshot === null) return;
  if (!member || snapshot.nid !== member.nid) incompatible();

  switch (snapshot.kind) {
    case "learn_flip":
      restoreExerciseSnapshot(snapshot, {
        kind: "learn_flip",
        nid: member.nid,
        forward: snapshot.forward,
      });
      return;
    case "review_flip":
      restoreExerciseSnapshot(snapshot, {
        kind: "review_flip",
        nid: member.nid,
        forward: snapshot.forward,
      });
      return;
    case "typed":
      restoreExerciseSnapshot(snapshot, {
        kind: "typed",
        nid: member.nid,
        target: member.target,
        syns: member.syns,
        optionalPrefix:
          grammaticalArticle(member, language) ??
          grammaticalInfinitiveMarker(member, language),
        language,
      });
      return;
    case "mc": {
      const correct = snapshot.forward
        ? teachingCue(member)
        : displayTarget(member, language);
      const shippedCorrect = snapshot.forward
        ? teachingCue({ ...member, def: courseDef(member) })
        : correct;
      if (
        !Number.isInteger(snapshot.correctIndex) ||
        (snapshot.options[snapshot.correctIndex] !== correct &&
          snapshot.options[snapshot.correctIndex] !== shippedCorrect)
      ) {
        incompatible();
      }
      restoreExerciseSnapshot(snapshot, {
        kind: "mc",
        nid: member.nid,
        forward: snapshot.forward,
        choices: {
          options: [...snapshot.options],
          correctIndex: snapshot.correctIndex,
        },
      });
      return;
    }
    case "gender": {
      const prompt = genderPrompt(member, language);
      if (prompt === null) incompatible();
      restoreExerciseSnapshot(snapshot, {
        kind: "gender",
        nid: member.nid,
        prompt,
      });
    }
  }
}