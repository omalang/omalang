import { devMarkOn } from "./devMark";
import { previewBuild } from "./previewBuild";
import { PRODUCT } from "./product";

export function theme3BuildEnabled(): boolean {
  return (
    process.env.NEXT_PUBLIC_POLKU_THEME3 === "1" &&
    PRODUCT.id === "omalang" &&
    (devMarkOn() || previewBuild())
  );
}
