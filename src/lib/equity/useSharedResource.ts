"use client";

import { useSyncExternalStore } from "react";
import type { ResourceState, SharedResource } from "./sharedResource";

const resources = new Map<string, SharedResource<unknown>>();

/** El recurso con ese nombre; lo crea la primera vez que alguien lo pide. */
export function shared<T>(id: string, create: () => SharedResource<T>): SharedResource<T> {
  if (!resources.has(id)) resources.set(id, create());
  return resources.get(id) as SharedResource<T>;
}

const LOADING: ResourceState<never> = { data: null, status: "loading" };
const readLoading = () => LOADING;
const subscribeNothing = () => () => {};

/** null: no pide nada. */
export function useResource<T>(resource: SharedResource<T> | null): ResourceState<T> {
  return useSyncExternalStore(resource?.subscribe ?? subscribeNothing, resource?.read ?? readLoading, readLoading);
}
