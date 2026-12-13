import { memo, useEffect, useRef, type ReactNode } from "react";
import { ArrowLeft, Orbit, SettingsCog as Settings } from "@/components/ui/app-icons";

export type CodexAnimationName =
  | "new-chat"
  | "search"
  | "projects"
  | "plugins"
  | "tasks"
  | "library"
  | "more"
  | "images";

type AnimatedIconProps = {
  size?: number;
  className?: string;
  strokeWidth?: number;
};

type LottieInstance = {
  play: () => void;
  goToAndPlay: (value: number, isFrame?: boolean) => void;
  setSubframe: (useSubFrames: boolean) => void;
  addEventListener: (name: string, callback: () => void) => void;
  destroy: () => void;
};

type LottiePlayer = {
  loadAnimation: (params: {
    container: HTMLElement;
    renderer: "svg";
    loop: boolean;
    autoplay: boolean;
    animationData: Record<string, unknown>;
    rendererSettings: {
      preserveAspectRatio: string;
      progressiveLoad: boolean;
      hideOnTransparent: boolean;
    };
  }) => LottieInstance;
};

const ANIMATION_LOADERS: Record<CodexAnimationName, () => Promise<{ default: Record<string, unknown> }>> = {
  "new-chat": () => import("@/assets/codex-animated-icons/new-chat.json"),
  search: () => import("@/assets/codex-animated-icons/search.json"),
  projects: () => import("@/assets/codex-animated-icons/projects.json"),
  plugins: () => import("@/assets/codex-animated-icons/plugins.json"),
  tasks: () => import("@/assets/codex-animated-icons/tasks.json"),
  library: () => import("@/assets/codex-animated-icons/library.json"),
  more: () => import("@/assets/codex-animated-icons/more.json"),
  images: () => import("@/assets/codex-animated-icons/images.json"),
};

let playerPromise: Promise<LottiePlayer> | null = null;
const dataCache = new Map<CodexAnimationName, Promise<Record<string, unknown>>>();

function loadLottiePlayer(): Promise<LottiePlayer> {
  if (!playerPromise) {
    playerPromise = import("lottie-web/build/player/lottie_light")
      .then((mod) => ((mod as unknown as { default?: LottiePlayer }).default ?? (mod as unknown as LottiePlayer)))
      .catch((error) => {
        playerPromise = null;
        throw error;
      });
  }
  return playerPromise;
}

function loadAnimationJson(name: CodexAnimationName): Promise<Record<string, unknown>> {
  const cached = dataCache.get(name);
  if (cached) return cached;
  const request = ANIMATION_LOADERS[name]()
    .then((mod) => mod.default)
    .catch((error) => {
      dataCache.delete(name);
      throw error;
    });
  dataCache.set(name, request);
  return request;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function clonePayload(payload: Record<string, unknown>): Record<string, unknown> {
  if (typeof structuredClone === "function") return structuredClone(payload);
  return JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
}

function cx(base: string, extra?: string) {
  return extra ? `${base} ${extra}` : base;
}

function renderCodexRestGlyph(animation: CodexAnimationName): ReactNode {
  switch (animation) {
    case "new-chat":
      return (
        <svg viewBox="0 0 20 20" fill="currentColor" className="codex-animated-icon-fallback" aria-hidden="true">
          <path d="M8.16675 2.50127C8.53391 2.50127 8.83161 2.7992 8.83179 3.16631C8.83179 3.53358 8.53402 3.83135 8.16675 3.83135H5.83374C4.72836 3.83135 3.83197 4.72797 3.83179 5.8333V14.1663C3.83179 15.2718 4.72825 16.1683 5.83374 16.1683H14.1667C15.2722 16.1683 16.1687 15.2718 16.1687 14.1663V11.8333C16.1689 11.4662 16.4666 11.1683 16.8337 11.1683C17.2007 11.1684 17.4986 11.4663 17.4988 11.8333V14.1663C17.4988 16.0063 16.0068 17.4983 14.1667 17.4983H5.83374C3.99371 17.4983 2.50171 16.0063 2.50171 14.1663V5.8333C2.50189 3.99343 3.99382 2.50127 5.83374 2.50127H8.16675Z" />
          <path fillRule="evenodd" clipRule="evenodd" d="M13.4265 3.10381C14.3857 2.15908 15.9276 2.16466 16.8796 3.11651C17.8339 4.07106 17.8372 5.61827 16.8865 6.57647L11.7244 11.7786C11.3005 12.2058 10.7622 12.5027 10.1746 12.6321L7.78784 13.1565C7.20661 13.2842 6.6889 12.766 6.81714 12.1849L7.34253 9.80498C7.47294 9.21426 7.77197 8.67391 8.20288 8.24932L13.4265 3.10381ZM15.9392 4.05694C15.5038 3.62172 14.7988 3.61907 14.3601 4.05108L9.13647 9.19659C8.88861 9.44077 8.71644 9.75138 8.64136 10.0911L8.28979 11.6849L9.88843 11.3333C10.2265 11.2588 10.5362 11.0878 10.78 10.8421L15.9421 5.63897C16.3769 5.20075 16.3756 4.49352 15.9392 4.05694Z" />
        </svg>
      );
    case "search":
      return (
        <svg viewBox="0 0 20 20" fill="currentColor" className="codex-animated-icon-fallback" aria-hidden="true">
          <path fillRule="evenodd" clipRule="evenodd" d="M9.16211 2.37976C12.8659 2.37994 15.8682 5.38291 15.8682 9.08679C15.8681 10.7173 15.2848 12.2106 14.3174 13.3729L17.5596 16.6161C17.8193 16.8758 17.8193 17.2968 17.5596 17.5565C17.2998 17.8158 16.8787 17.8161 16.6191 17.5565L13.3691 14.3075C12.2186 15.2358 10.7557 15.7928 9.16211 15.7928C5.45823 15.7928 2.45525 12.7906 2.45508 9.08679C2.45508 5.3828 5.45812 2.37976 9.16211 2.37976ZM9.16211 3.70984C6.19266 3.70984 3.78516 6.11734 3.78516 9.08679C3.78533 12.0561 6.19277 14.4628 9.16211 14.4628C12.1313 14.4626 14.5379 12.056 14.5381 9.08679C14.5381 6.11745 12.1314 3.71001 9.16211 3.70984Z" />
        </svg>
      );
    case "projects":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="codex-animated-icon-fallback" aria-hidden="true">
          <path fillRule="evenodd" clipRule="evenodd" d="M6.94922 2.66846C7.58278 2.66846 8.20047 2.86911 8.71289 3.2417L9.77734 4.01611C10.0625 4.2235 10.4062 4.33545 10.7588 4.33545H15.167C16.8228 4.33563 18.165 5.67767 18.165 7.3335V14.3335C18.165 15.9893 16.8228 17.3314 15.167 17.3315H4.83301C3.17722 17.3314 1.83496 15.9893 1.83496 14.3335V5.6665C1.83514 4.01083 3.17733 2.66863 4.83301 2.66846H6.94922ZM3.16504 9.83057V14.3335C3.16504 15.2548 3.91176 16.0013 4.83301 16.0015H15.167C16.0882 16.0013 16.835 15.2548 16.835 14.3335V9.83057H3.16504ZM4.83301 3.99854C3.91187 3.99871 3.16521 4.74537 3.16504 5.6665V8.50049H16.835V7.3335C16.835 6.41221 16.0882 5.6657 15.167 5.66553H10.7588C10.1251 5.66553 9.50759 5.46402 8.99512 5.09131L7.93066 4.31787C7.64551 4.11049 7.30181 3.99854 6.94922 3.99854H4.83301Z" fill="currentColor" />
        </svg>
      );
    case "plugins":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="codex-animated-icon-fallback" aria-hidden="true">
          <path fillRule="evenodd" clipRule="evenodd" d="M10.3123 1.85547C15.2771 1.85547 18.391 5.73725 18.0809 10.1797C17.9647 11.8429 17.0564 13.0834 15.8231 13.5879C14.7326 14.0337 13.47 13.8674 12.4461 13.0293C11.7934 13.5786 11.0359 13.9386 10.2449 14.0049C9.32652 14.0816 8.42804 13.757 7.70197 13.0029L7.66389 12.9639C7.642 12.9408 7.61006 12.9054 7.57014 12.8633C7.49037 12.7791 7.3782 12.6616 7.24982 12.5264C6.99227 12.2551 6.66818 11.9143 6.40217 11.6367L6.34357 11.5684C6.06899 11.2168 6.099 10.707 6.42756 10.3906L6.63459 10.1904L5.89533 9.4209C5.64063 9.15629 5.64831 8.73517 5.91291 8.48047C6.17753 8.22606 6.59874 8.23452 6.85334 8.49902L7.59357 9.26758L9.38557 7.54297L8.64533 6.77344C8.39063 6.50883 8.39831 6.08771 8.66291 5.83301C8.92752 5.57835 9.34866 5.58697 9.60334 5.85156L10.3436 6.62012L10.5604 6.41309C10.9126 6.07453 11.4734 6.08657 11.8104 6.44043L13.1072 7.80371C13.8503 8.56878 14.1444 9.47864 14.0252 10.3955C13.9486 10.9833 13.7041 11.5416 13.3485 12.0479C13.9958 12.5468 14.7208 12.6019 15.3192 12.3574C16.0315 12.0661 16.6687 11.3039 16.7537 10.0869C17.0141 6.35655 14.4499 3.18555 10.3123 3.18555C6.6529 3.18579 3.49073 5.98227 3.24494 9.50195C2.97008 13.4404 5.75621 16.7634 9.99787 16.7637C11.4792 16.7637 12.9444 16.412 13.9949 15.668C14.2945 15.4561 14.7094 15.527 14.9217 15.8262C15.134 16.1259 15.0632 16.5416 14.7635 16.7539C13.4191 17.7061 11.6557 18.0938 9.99787 18.0938C4.9396 18.0934 1.5924 14.0706 1.91779 9.40918C2.21615 5.13666 6.01184 1.85571 10.3123 1.85547ZM7.67072 11.04C7.8573 11.2357 8.04954 11.4365 8.21369 11.6094C8.34275 11.7453 8.45587 11.8647 8.53596 11.9492C8.57591 11.9914 8.60776 12.0257 8.62971 12.0488L8.66389 12.084C9.12159 12.5574 9.62959 12.7208 10.1336 12.6787C10.6588 12.6348 11.2424 12.3601 11.785 11.8379C12.3336 11.3098 12.6385 10.7414 12.7059 10.2246C12.77 9.7323 12.6301 9.21889 12.1502 8.72656L12.1444 8.7207L11.1571 7.68457L7.67072 11.04Z" fill="currentColor" />
        </svg>
      );
    case "tasks":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="codex-animated-icon-fallback" aria-hidden="true">
          <circle cx="10" cy="10" r="7.5" stroke="currentColor" strokeWidth="1.33" />
          <path d="M9.99996 5.8335V9.82757C9.99996 9.93808 9.95606 10.0441 9.87792 10.1222L7.91663 12.0835" stroke="currentColor" strokeWidth="1.33" strokeLinecap="round" />
        </svg>
      );
    case "library":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="codex-animated-icon-fallback" aria-hidden="true">
          <path fillRule="evenodd" clipRule="evenodd" d="M14.4021 2.64802C15.5977 2.4372 16.7381 3.23563 16.949 4.43122L18.7312 14.5416C18.942 15.7371 18.1444 16.8774 16.949 17.0884L15.4548 17.3511C14.2594 17.5618 13.1189 16.7643 12.908 15.5689L12.0515 10.7095V15.1334C12.0513 16.3473 11.0673 17.3316 9.85327 17.3316H8.33667C7.73973 17.3315 7.19954 17.0919 6.80347 16.7056C6.40733 17.0919 5.86729 17.3316 5.27026 17.3316H3.75366C2.53973 17.3315 1.5556 16.3473 1.55542 15.1334V4.86677C1.55549 3.65276 2.53966 2.6686 3.75366 2.66853H5.27026C5.86695 2.66853 6.4074 2.90664 6.80347 3.29255C7.19948 2.90662 7.74007 2.66866 8.33667 2.66853H9.85327C10.5993 2.66853 11.2576 3.04071 11.655 3.60896C11.972 3.25511 12.4048 3.00061 12.9089 2.91169L14.4021 2.64802ZM15.6394 4.66169C15.556 4.1897 15.1056 3.87452 14.6335 3.95759L13.1394 4.22126C12.6674 4.30473 12.3521 4.75503 12.4353 5.22712L14.2185 15.3375C14.3018 15.8097 14.7521 16.1248 15.2244 16.0416L16.7175 15.7779C17.1897 15.6946 17.5047 15.2452 17.4216 14.773L15.6394 4.66169ZM3.75366 3.9986C3.2742 3.99868 2.88557 4.3873 2.8855 4.86677V15.1334C2.88568 15.6127 3.27427 16.0015 3.75366 16.0015H5.27026C5.74972 16.0015 6.13825 15.6128 6.13843 15.1334V4.86677C6.13836 4.38726 5.74979 3.9986 5.27026 3.9986H3.75366ZM8.33667 3.9986C7.85737 3.99887 7.46858 4.38743 7.46851 4.86677V15.1334C7.46869 15.6126 7.85744 16.0013 8.33667 16.0015H9.85327C10.3327 16.0015 10.7213 15.6128 10.7214 15.1334V4.86677C10.7214 4.38726 10.3328 3.9986 9.85327 3.9986H8.33667Z" fill="currentColor" />
        </svg>
      );
    case "more":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="codex-animated-icon-fallback" aria-hidden="true">
          <path d="M4.1665 8.50146C4.9939 8.50146 5.66535 9.17215 5.66553 9.99951C5.66553 10.827 4.99401 11.4985 4.1665 11.4985C3.33915 11.4984 2.66846 10.8269 2.66846 9.99951C2.66863 9.17226 3.33926 8.50164 4.1665 8.50146Z" fill="currentColor" />
          <path d="M9.99951 8.50146C10.8269 8.50146 11.4984 9.17215 11.4985 9.99951C11.4985 10.827 10.827 11.4985 9.99951 11.4985C9.17227 11.4982 8.50146 10.8268 8.50146 9.99951C8.50164 9.17234 9.17238 8.50177 9.99951 8.50146Z" fill="currentColor" />
          <path d="M15.8335 8.50146C16.6607 8.50166 17.3323 9.17228 17.3325 9.99951C17.3325 10.8269 16.6608 11.4983 15.8335 11.4985C15.0061 11.4984 14.3354 10.8269 14.3354 9.99951C14.3356 9.17226 15.0062 8.50164 15.8335 8.50146Z" fill="currentColor" />
        </svg>
      );
    case "images":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className="codex-animated-icon-fallback" aria-hidden="true">
          <path d="M8.7587 3H15.2413C16.0463 2.99999 16.7106 2.99998 17.2518 3.04419C17.8139 3.09012 18.3306 3.18868 18.816 3.43597C19.5686 3.81947 20.1805 4.43139 20.564 5.18404C20.8113 5.66937 20.9099 6.18608 20.9558 6.74817C21 7.28936 21 7.95372 21 8.75868V15.2413C21 16.0463 21 16.7106 20.9558 17.2518C20.9099 17.8139 20.8113 18.3306 20.564 18.816C20.1805 19.5686 19.5686 20.1805 18.816 20.564C18.3306 20.8113 17.8139 20.9099 17.2518 20.9558C16.7106 21 16.0463 21 15.2413 21H8.75868C7.95372 21 7.28936 21 6.74817 20.9558C6.18608 20.9099 5.66937 20.8113 5.18404 20.564C4.43139 20.1805 3.81947 19.5686 3.43597 18.816C3.18868 18.3306 3.09012 17.8139 3.04419 17.2518C2.99998 16.7106 2.99999 16.0463 3 15.2413V8.7587C2.99999 7.95373 2.99998 7.28937 3.04419 6.74817C3.09012 6.18608 3.18868 5.66937 3.43597 5.18404C3.81947 4.43139 4.43139 3.81947 5.18404 3.43597C5.66937 3.18868 6.18608 3.09012 6.74817 3.04419C7.28937 2.99998 7.95373 2.99999 8.7587 3ZM6.91104 5.03755C6.47262 5.07337 6.24842 5.1383 6.09202 5.21799C5.7157 5.40973 5.40973 5.7157 5.21799 6.09202C5.1383 6.24842 5.07337 6.47262 5.03755 6.91104C5.00078 7.36113 5 7.94342 5 8.8V13.5857L5.87868 12.707C7.05026 11.5355 8.94975 11.5355 10.1213 12.7071L16.4073 18.9931C16.6681 18.9878 16.8913 18.9786 17.089 18.9624C17.5274 18.9266 17.7516 18.8617 17.908 18.782C18.2843 18.5903 18.5903 18.2843 18.782 17.908C18.8617 17.7516 18.9266 17.5274 18.9624 17.089C18.9992 16.6389 19 16.0566 19 15.2V8.8C19 7.94342 18.9992 7.36113 18.9624 6.91104C18.9266 6.47262 18.8617 6.24842 18.782 6.09202C18.5903 5.7157 18.2843 5.40973 17.908 5.21799C17.7516 5.1383 17.5274 5.07337 17.089 5.03755C16.6389 5.00078 16.0566 5 15.2 5H8.8C7.94342 5 7.36113 5.00078 6.91104 5.03755ZM13.5858 19L8.70711 14.1213C8.31658 13.7307 7.68342 13.7307 7.2929 14.1213L5.00694 16.4072C5.01219 16.668 5.0214 16.8912 5.03755 17.089C5.07337 17.5274 5.1383 17.7516 5.21799 17.908C5.40973 18.2843 5.7157 18.5903 6.09202 18.782C6.24842 18.8617 6.47262 18.9266 6.91104 18.9624C7.36113 18.9992 7.94342 19 8.8 19H13.5858ZM14.5 8.5C13.9477 8.5 13.5 8.94772 13.5 9.5C13.5 10.0523 13.9477 10.5 14.5 10.5C15.0523 10.5 15.5 10.0523 15.5 9.5C15.5 8.94772 15.0523 8.5 14.5 8.5ZM11.5 9.5C11.5 7.84315 12.8431 6.5 14.5 6.5C16.1569 6.5 17.5 7.84315 17.5 9.5C17.5 11.1569 16.1569 12.5 14.5 12.5C12.8431 12.5 11.5 11.1569 11.5 9.5Z" />
        </svg>
      );
  }
}

export const CodexAnimatedIcon = memo(function CodexAnimatedIcon({
  animation,
  size = 16,
  className,
}: {
  animation: CodexAnimationName;
  size?: number;
  className?: string;
}) {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const stageRef = useRef<HTMLSpanElement | null>(null);
  const activeRef = useRef<LottieInstance | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;

    const trigger =
      host.closest<HTMLElement>(
        'button, [role="menuitem"], [role="option"], [role="tab"], [role="treeitem"], .atlas-search-input',
      ) ?? host;

    const cleanupInstance = () => {
      delete host.dataset.playing;
      activeRef.current?.destroy();
      activeRef.current = null;
      busyRef.current = false;
    };

    const startPlayback = () => {
      if (disposed || busyRef.current || prefersReducedMotion() || (typeof document !== "undefined" && document.hidden)) {
        return;
      }
      if (trigger.matches?.(':disabled, [aria-disabled="true"], [data-disabled]')) {
        return;
      }
      busyRef.current = true;
      void Promise.all([loadLottiePlayer(), loadAnimationJson(animation)])
        .then(([player, rawData]) => {
          const stage = stageRef.current;
          if (disposed || !stage) {
            busyRef.current = false;
            return;
          }
          delete host.dataset.playing;
          activeRef.current?.destroy();
          stage.textContent = "";
          const instance = player.loadAnimation({
            container: stage,
            renderer: "svg",
            loop: false,
            autoplay: false,
            animationData: clonePayload(rawData),
            rendererSettings: {
              preserveAspectRatio: "xMidYMid meet",
              progressiveLoad: false,
              hideOnTransparent: true,
            },
          });
          instance.setSubframe(true);
          activeRef.current = instance;
          instance.addEventListener("complete", cleanupInstance);
          instance.goToAndPlay(0, true);
          host.dataset.playing = "true";
        })
        .catch(() => {
          delete host.dataset.playing;
          busyRef.current = false;
        });
    };

    const onFocus = () => {
      if (trigger.matches?.(":focus-visible") || trigger.classList.contains("atlas-search-input")) {
        startPlayback();
      }
    };

    trigger.addEventListener("pointerenter", startPlayback, { passive: true });
    trigger.addEventListener("focusin", onFocus, { passive: true });

    return () => {
      disposed = true;
      trigger.removeEventListener("pointerenter", startPlayback);
      trigger.removeEventListener("focusin", onFocus);
      delete host.dataset.playing;
      activeRef.current?.destroy();
      activeRef.current = null;
      busyRef.current = false;
    };
  }, [animation]);

  return (
    <span
      ref={hostRef}
      className={cx("codex-animated-icon", className)}
      data-codex-animation={animation}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {renderCodexRestGlyph(animation)}
      <span ref={stageRef} className="codex-animated-icon-stage" />
    </span>
  );
});

export function AnimatedComposeIcon({ size = 16, className }: AnimatedIconProps) {
  return <CodexAnimatedIcon animation="new-chat" size={size} className={className} />;
}

export function AnimatedSearchIcon({ size = 16, className }: AnimatedIconProps) {
  return <CodexAnimatedIcon animation="search" size={size} className={className} />;
}

export function AnimatedProjectsIcon({ size = 16, className }: AnimatedIconProps) {
  return <CodexAnimatedIcon animation="projects" size={size} className={className} />;
}

export function AnimatedPluginsIcon({ size = 16, className }: AnimatedIconProps) {
  return <CodexAnimatedIcon animation="plugins" size={size} className={className} />;
}

export function AnimatedTasksIcon({ size = 16, className }: AnimatedIconProps) {
  return <CodexAnimatedIcon animation="tasks" size={size} className={className} />;
}

export function AnimatedLibraryIcon({ size = 16, className }: AnimatedIconProps) {
  return <CodexAnimatedIcon animation="library" size={size} className={className} />;
}

export function AnimatedMoreIcon({ size = 16, className }: AnimatedIconProps) {
  return <CodexAnimatedIcon animation="more" size={size} className={className} />;
}

export function AnimatedImagesIcon({ size = 16, className }: AnimatedIconProps) {
  return <CodexAnimatedIcon animation="images" size={size} className={className} />;
}

export function AnimatedSettingsIcon({ size = 18, className, strokeWidth = 1.75 }: AnimatedIconProps) {
  return <Settings size={size} strokeWidth={strokeWidth} className={cx("anim-icon anim-icon-spin", className)} aria-hidden />;
}

export function AnimatedBackIcon({ size = 16, className, strokeWidth = 2 }: AnimatedIconProps) {
  return <ArrowLeft size={size} strokeWidth={strokeWidth} className={cx("anim-icon anim-icon-nudge-left", className)} aria-hidden />;
}

export function AnimatedOrbitIcon({ size = 16, className, strokeWidth = 2 }: AnimatedIconProps) {
  return <Orbit size={size} strokeWidth={strokeWidth} className={cx("anim-icon anim-icon-orbit", className)} aria-hidden />;
}
