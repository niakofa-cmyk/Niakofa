/** Persisted Spirit Animal values accepted by the API. */
export const VALID_SPIRIT_ANIMALS = [
  "sankofa_bird",
  "black_panther",
  "elephant",
  "lion",
  "fish_eagle",
] as const;

export type SpiritAnimalId = typeof VALID_SPIRIT_ANIMALS[number];

export function isValidSpiritAnimal(value: unknown): value is SpiritAnimalId {
  return typeof value === "string" &&
    (VALID_SPIRIT_ANIMALS as readonly string[]).includes(value);
}

export const DEFAULT_SPIRIT_ANIMAL: SpiritAnimalId = "sankofa_bird";

/**
 * Session payloads (login / GET /users/:id / Google) carry the member's
 * chosen companion so SpiritEnvironmentProvider can theme the app from
 * currentUser.spirit_animal. The choice lives in user_settings, not on
 * the users row, so routes attach it explicitly; a missing/invalid
 * stored value falls back to the default companion.
 */
export function withSpiritAnimal<T extends object>(
  user: T,
  stored: unknown,
): T & { spirit_animal: SpiritAnimalId } {
  return {
    ...user,
    spirit_animal: isValidSpiritAnimal(stored) ? stored : DEFAULT_SPIRIT_ANIMAL,
  };
}
