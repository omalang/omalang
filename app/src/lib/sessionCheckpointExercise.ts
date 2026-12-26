import { displayTarget, isChoiceMeaning, type LessonMember } from "./content";
import {
  InvalidExerciseCheckpointError,
  restoreExerciseSnapshot,
  type ExerciseSnapshot,
} from "./exerciseCheckpoint";
import {
  genderPrompt,
  typingPrefixes,
} from "./gender";
import { typedHiddenAnswers } from "./typedHiddenAnswers";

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
        hiddenAnswers: typedHiddenAnswers(member, language),
        optionalPrefix: typingPrefixes(member, language),
        language,
      });
      return;
    case "mc": {
      const correct = snapshot.options[snapshot.correctIndex];
      if (
        !Number.isInteger(snapshot.correctIndex) ||
        !(snapshot.forward
          ? isChoiceMeaning(member, correct)
          : correct === displayTarget(member, language))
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