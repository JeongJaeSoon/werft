import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import face from "@/images/werft-face-64.webp";
import { appName } from "./shared";

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <>
          <img
            src={face.src}
            alt=""
            width={24}
            height={24}
            className="rounded-md"
          />
          <span className="font-medium">{appName}</span>
        </>
      ),
    },
  };
}
