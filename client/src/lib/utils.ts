import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { createTV } from "tailwind-variants/lite";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Share tailwind-merge with cn() instead of bundling a second merger.
export const tv = createTV({ twMerge });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WithoutChild<T> = T extends { child?: any } ? Omit<T, "child"> : T;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WithoutChildren<T> = T extends { children?: any }
  ? Omit<T, "children">
  : T;
export type WithoutChildrenOrChild<T> = WithoutChildren<WithoutChild<T>>;
export type WithElementRef<T, U extends HTMLElement = HTMLElement> = T & {
  ref?: U | null;
};
