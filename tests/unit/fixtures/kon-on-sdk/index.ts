/**
 * kon-on-sdk — a test-only kon that imports nothing from Kitsuden but `@kitsuden/kon-sdk`,
 * as a kon published to npm does. tests/unit/kon-sdk-host.test.ts imports it after the
 * host is registered and checks that what it gets is the server's own engine.
 */
import {
  AppError,
  PermanentError,
  asSystem,
  defineKonSdk,
  defineOperation,
  queue,
} from "@kitsuden/kon-sdk";
import { z } from "@kitsuden/kon-sdk/zod";

/** Thrown by the kon, caught by the "server" (the test) with its own `AppError`. */
export function failAsKon(): never {
  throw AppError.notFound("Note not found");
}

export const fromSdk = {
  AppError,
  PermanentError,
  asSystem,
  queue,
  defineKonSdk,
  defineOperation,
  z,
};
