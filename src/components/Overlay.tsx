"use client";

import { createContext, useCallback, useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

let locks = 0;
let unlockScroll: (() => void) | null = null;

/** Deja quieta la página de atrás, sin que se corra al desaparecer la barra. Con varios abiertos, hasta que cierra el último. */
function lockScroll(): () => void {
  if (locks++ === 0) {
    const { documentElement: root, body } = document;
    const before = { overflow: root.style.overflow, padding: body.style.paddingRight };
    const bar = window.innerWidth - root.clientWidth;
    root.style.overflow = "hidden";
    if (bar > 0) body.style.paddingRight = `${bar}px`;
    unlockScroll = () => {
      root.style.overflow = before.overflow;
      body.style.paddingRight = before.padding;
    };
  }
  return () => {
    if (--locks === 0) unlockScroll?.();
  };
}

const CloseContext = createContext<() => void>(() => {});

const KIND_CLASS = {
  drawer: "overlay-drawer my-0 mr-0 ml-auto h-dvh max-h-none w-full border-l",
  modal: "overlay-modal m-auto max-h-none w-[calc(100vw-1rem)] rounded-2xl border",
  palette: "overlay-modal overlay-palette mx-auto mt-[12vh] mb-auto max-h-none w-[calc(100vw-2rem)] rounded-2xl border",
} as const;

interface OverlayProps {
  kind: keyof typeof KIND_CLASS;
  /** Nombre para el lector de pantalla. Si el título está a la vista, va su id en `labelledBy`. */
  label?: string;
  labelledBy?: string;
  onClose: () => void;
  /** Un formulario a medio cargar no se cierra por tocar afuera. */
  closeOnBackdrop?: boolean;
  id?: string;
  /** Ancho máximo. */
  widthClass: string;
  className?: string;
  children: ReactNode;
}

/**
 * Base de los paneles laterales y las ventanas. El `<dialog>` nativo encierra el foco, cierra de a uno con
 * Escape y devuelve el foco a lo que lo abrió. El foco entra a lo marcado con `data-autofocus` o al panel.
 * Se monta abierto; `onClose` llega cuando termina la salida, y ahí quien lo usa lo desmonta.
 */
export function Overlay({ kind, label, labelledBy, onClose, closeOnBackdrop = true, id, widthClass, className = "", children }: OverlayProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const isClosingRef = useRef(false);
  const pressedBackdropRef = useRef(false);

  useLayoutEffect(() => {
    const dialog = ref.current!;
    const unlock = lockScroll();
    isClosingRef.current = false;
    dialog.showModal();
    (dialog.querySelector<HTMLElement>("[data-autofocus]") ?? dialog).focus({ preventScroll: true });
    return () => {
      isClosingRef.current = true;
      dialog.close();
      unlock();
    };
  }, []);

  const close = useCallback(async () => {
    const dialog = ref.current;
    if (!dialog || isClosingRef.current) return;
    isClosingRef.current = true;
    dialog.close();
    await Promise.allSettled(dialog.getAnimations().map((a) => a.finished));
    // Si mientras tanto lo desmontaron, ya está cerrado.
    if (ref.current) onClose();
  }, [onClose]);

  return (
    <dialog
      ref={ref}
      // La app busca `[role="dialog"]` para no usar sus atajos con una ventana abierta.
      role="dialog"
      aria-modal="true"
      aria-label={label}
      aria-labelledby={labelledBy}
      tabIndex={-1}
      onCancel={(e) => {
        // Un selector de archivos cancelado también avisa con este evento.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        void close();
      }}
      // El navegador puede cerrarlo sin preguntar, por ejemplo con dos Escape seguidos. Si ya está abierto otra vez,
      // el aviso es viejo: en desarrollo React lo monta dos veces y el cierre de la primera llega con la segunda abierta.
      onClose={(e) => {
        if (!e.currentTarget.open) void close();
      }}
      // El fondo es el propio dialog. Tiene que empezar ahí: seleccionar texto y soltar afuera no cierra.
      onPointerDown={(e) => {
        pressedBackdropRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (closeOnBackdrop && pressedBackdropRef.current && e.target === e.currentTarget) void close();
      }}
      className={`fixed inset-0 overflow-hidden border-[var(--border-strong)] bg-[var(--surface-panel)] p-0 text-[var(--ink-primary)] shadow-[var(--shadow-popover)] outline-none ${KIND_CLASS[kind]} ${widthClass}`}
    >
      <CloseContext value={close}>
        <div id={id} className={`flex flex-col ${kind === "drawer" ? "h-full" : "max-h-[92dvh]"} ${className}`}>
          {children}
        </div>
      </CloseContext>
    </dialog>
  );
}

/** La cruz de un `Overlay`: cierra con la salida animada. */
export function OverlayClose({ label, id }: { label: string; id?: string }) {
  const close = useContext(CloseContext);
  return (
    <button
      id={id}
      type="button"
      onClick={close}
      aria-label={label}
      className="inline-flex min-h-8 min-w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-hairline)] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
    >
      <X aria-hidden className="h-4 w-4" />
    </button>
  );
}
