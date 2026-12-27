"use client";

import { useEffect, useState } from "react";

type Card = typeof import("./IssuerCreditCard").IssuerCreditCard;

let loaded: Card | null = null;

/** Baja la ficha del emisor, con sus balances, sin mostrarla. */
export function preloadIssuerCreditCard(): Promise<Card> {
  return import("./IssuerCreditCard").then((m) => (loaded = m.IssuerCreditCard));
}

/**
 * La ficha del emisor sin sumar los balances a la carga inicial. Si ya se bajó sale en el primer dibujo:
 * `next/dynamic` la demora 300 ms y al aparecer empuja lo de abajo.
 */
export function LazyIssuerCreditCard(props: { issuerName: string; onOpen: () => void }) {
  const [card, setCard] = useState<{ Card: Card } | null>(loaded && { Card: loaded });

  useEffect(() => {
    if (card) return;
    let active = true;
    preloadIssuerCreditCard().then(
      (Card) => active && setCard({ Card }),
      () => {}
    );
    return () => {
      active = false;
    };
  }, [card]);

  return card && <card.Card {...props} />;
}
