export function LessonPurpose({ text, className }: { text: string | null; className?: string }) {
  if (!text) return null;
  return <span className={className} data-lesson-purpose="">{text}</span>;
}
