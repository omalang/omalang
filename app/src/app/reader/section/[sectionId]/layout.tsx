import type React from "react";

export function generateStaticParams() {
  return [{ sectionId: "__shell" }];
}

export default function ShellParamLayout({ children }: { children: React.ReactNode }) {
  return children;
}
