import { DECIMALS } from "./constants.js";

const U64_MAX = 2n ** 64n - 1n;

/// Parse a plain decimal string (e.g. "1.000001") into base units exactly,
/// without going through floating point.
///
/// Throws if the input is not a plain decimal (sign, exponent, separators and
/// whitespace are all rejected), cannot be represented exactly with `DECIMALS`
/// decimal places, does not fit in a u64, or is zero when `allowZero` is unset.
export const parseAmount = (
  input: string,
  name: string,
  { allowZero = false }: { allowZero?: boolean } = {},
): bigint => {
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(input)) {
    throw new Error(`Invalid ${name}. Must be a plain decimal number.`);
  }

  const [whole = "", fraction = ""] = input.split(".");
  // Digits past the supported precision are only acceptable when they are zeros.
  if (/[^0]/.test(fraction.slice(DECIMALS))) {
    throw new Error(
      `Invalid ${name}. Must have at most ${DECIMALS} decimal places.`,
    );
  }

  const raw = BigInt(whole + fraction.slice(0, DECIMALS).padEnd(DECIMALS, "0"));
  if (raw > U64_MAX) {
    throw new Error(`Invalid ${name}. Exceeds the maximum u64 value.`);
  }
  if (raw === 0n && !allowZero) {
    throw new Error(`Invalid ${name}. Must be greater than zero.`);
  }

  return raw;
};
