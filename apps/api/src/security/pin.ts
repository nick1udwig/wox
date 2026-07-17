import { hash, verify } from "@node-rs/argon2";
import { AppError } from "../errors";

const pinPattern = /^(?:\d{6,}|.{10,})$/s;

export function validatePin(pin: string): void {
  if (!pinPattern.test(pin) || pin.length > 128) {
    throw new AppError(400, "BAD_REQUEST", "Use at least six digits or a passphrase of at least ten characters.");
  }
}

export async function hashPin(pin: string): Promise<string> {
  validatePin(pin);
  return hash(pin, {
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
    outputLen: 32,
  });
}

export async function verifyPinHash(encodedHash: string, pin: string): Promise<boolean> {
  try {
    return await verify(encodedHash, pin);
  } catch {
    return false;
  }
}
