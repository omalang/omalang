import type { ComponentPropsWithRef, ReactElement } from "react";
import styles from "./VisualPrimitives.module.css";

export type RaisedActionProps = ComponentPropsWithRef<"button"> & {
  tone?: "primary" | "wrong";
};

export function RaisedAction({
  type,
  className,
  children,
  tone = "primary",
  ...rest
}: RaisedActionProps): ReactElement<ComponentPropsWithRef<"button">> {
  const combinedClasses = [
    styles.scope,
    styles.action,
    tone === "wrong" ? styles.wrong : undefined,
    className,
  ].filter(Boolean).join(" ");

  return (
    <button
      type={type ?? "button"}
      {...rest}
      className={combinedClasses}
    >
      {children}
    </button>
  );
}
